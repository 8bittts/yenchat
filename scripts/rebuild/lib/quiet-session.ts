// The steps of a measuring session (`147-quiet-session.ts`): each runs on a
// quiet Mac, counts only with its receipt and its files, and is not run again
// once it is done. A step that stopped starts anew, because the sides of a
// comparison must take turns in one run.

import { type ChildProcess, spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { sha256 } from "../../lib/rebuild-data";
import { freshDir } from "./host";
import { throwIfInterrupted } from "./interrupt";
import { type MeasuredRun, summaryOf } from "./measure";
import type { QuietReading } from "./quiet-mac";
import { LEAVE_S, type Watch } from "./quiet-watch";

export interface SessionStep {
	name: string;
	/** What it measures, for the person at the Mac. */
	title: string;
	minutes: number;
	/** What macOS may ask the person while it starts. */
	ask?: string;
	command: (dir: string) => string[];
	/** The line that only a whole measurement prints. */
	receipt: RegExp;
	/** The result files in the step's folder. */
	files: string[];
	measurement?: {
		kind: "keys" | "runtime" | "pane";
		runs: number;
		subjects: number;
	};
	/** The lines of the log that go into the summary. */
	keep: RegExp;
	/** The lines after which nothing can ask for the person any more. */
	leave?: { line: RegExp; count: number };
}

/** Say in what state the Mac is, or throw what is in the way. */
export type Check = (display?: string) => Promise<QuietReading>;

interface DoneStep {
	started: string;
	ended: string;
	before: QuietReading;
	after: QuietReading;
	/** The digest of each result file and of the log, by its path in the session's folder. */
	files: Record<string, string>;
}

interface State {
	/** What the numbers belong to: the apps, the libraries, the commit and macOS. */
	identity: Record<string, string>;
	display?: string;
	steps: Record<string, DoneStep>;
}

export interface Session {
	work: string;
	steps: SessionStep[];
	identity: Record<string, string>;
	check: Check;
	watch: Watch;
	say: (line: string) => void;
}

const AGAIN = "Paste the same command again; it keeps what is done.";

function verifyFinished(work: string, step: SessionStep, done: DoneStep) {
	const log = Object.keys(done.files).find((file) => file.endsWith("/log.txt"));
	if (
		!log ||
		dirname(dirname(log)) !== "." ||
		!dirname(log).startsWith(`${step.name}-`)
	) {
		throw new Error(`No result log for the finished step ${step.name}`);
	}
	const dir = dirname(log);
	const expected = [...step.files, "log.txt"].map((file) => join(dir, file));
	for (const file of expected) {
		const kept = join(work, file);
		if (!existsSync(kept) || sha256(readFileSync(kept)) !== done.files[file])
			throw new Error(
				`${file} of the finished step ${step.name} was changed or lost`,
			);
	}
	if (expected.length !== Object.keys(done.files).length)
		throw new Error(`Unexpected files for the finished step ${step.name}`);
	const why = missingResult(
		step,
		join(work, dir),
		0,
		readFileSync(join(work, log), "utf8"),
	);
	if (why) throw new Error(`Cannot use the finished step ${step.name}: ${why}`);
}

function readState({ work, identity, steps }: Session): State {
	const path = join(work, "session.json");
	if (!existsSync(path)) return { identity, steps: {} };
	const state: State = JSON.parse(readFileSync(path, "utf8"));
	const names = new Set([
		...Object.keys(identity),
		...Object.keys(state.identity),
	]);
	const changed = [...names].filter((n) => identity[n] !== state.identity[n]);
	if (changed.length > 0)
		throw new Error(
			`${changed.join(", ")} changed since this session began; give --work a new folder`,
		);
	for (const step of steps) {
		const done = state.steps[step.name];
		if (done) verifyFinished(work, step, done);
	}
	return state;
}

function writeState(work: string, state: State): void {
	const path = join(work, "session.json");
	writeFileSync(`${path}.part`, `${JSON.stringify(state, null, "\t")}\n`);
	renameSync(`${path}.part`, path);
}

/** Run the step's command with its output in a file, and hand each line on. */
async function execute(
	command: string[],
	log: string,
	seen: (line: string) => void,
	started: (child: ChildProcess) => void,
): Promise<number | null> {
	writeFileSync(log, "");
	const [program, ...args] = command as [string, ...string[]];
	const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
	started(child);
	for (const input of [child.stdout, child.stderr])
		createInterface({ input }).on("line", (line) => {
			appendFileSync(log, `${line}\n`);
			seen(line);
		});
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", resolve);
	});
}

/** Why the step has no result; empty when it has one. */
function missingResult(
	step: SessionStep,
	dir: string,
	status: number | null,
	log: string,
): string {
	if (status !== 0)
		return (
			log.match(/^FAIL.*$/gm)?.at(-1) ??
			`it ended with ${status}; see ${join(dir, "log.txt")}`
		);
	const absent = /^(?:ABSENT|CONTROL\|not held)\|.*$/m.exec(log);
	if (absent) return absent[0];
	if (!step.receipt.test(log))
		return `it printed no receipt of a measurement: ${/^LABEL\|.*$/m.exec(log)?.[0] ?? "no label"}`;
	const file = step.files.find((name) => !validResult(step, dir, name, log));
	return file ? `it wrote no complete ${file}` : "";
}

function validSubject(
	subject: { runs: MeasuredRun[]; summary: unknown },
	count: number,
) {
	const reported = subject.runs.filter((r) => r.reported === true);
	return (
		reported.length === count &&
		reported.every(
			(r) =>
				typeof r.receipt === "string" &&
				r.receipt.length > 0 &&
				Object.keys(r.values).length > 0,
		) &&
		isDeepStrictEqual(summaryOf(reported), subject.summary)
	);
}

function matchesControl(
	value: Record<string, unknown>,
	log: string,
	runs: number,
) {
	const matches = [
		...log.matchAll(/^CONTROL\|held\|one frame of (\S+) Hz (.*)$/gm),
	];
	const first = matches[0];
	return (
		matches.length === 1 &&
		first &&
		value.verdict === "slower" &&
		value.runsPerSide === runs &&
		value.hz === Number(first[1]) &&
		isDeepStrictEqual(JSON.parse(first[2] ?? ""), value)
	);
}

function validResult(
	{ measurement }: SessionStep,
	dir: string,
	name: string,
	log: string,
): boolean {
	try {
		const value = JSON.parse(readFileSync(join(dir, name), "utf8"));
		if (typeof value !== "object" || value === null || Array.isArray(value))
			return false;
		if (!measurement) return true;
		if (name === "control.json")
			return !!matchesControl(value, log, measurement.runs);
		if (value.kind !== measurement.kind || value.label !== "measured")
			return false;
		const subjects = Object.values<{ runs: MeasuredRun[]; summary: unknown }>(
			value.subjects,
		);
		return (
			subjects.length === measurement.subjects &&
			subjects.every((s) => validSubject(s, measurement.runs))
		);
	} catch {
		return false;
	}
}

function writeSummary({ work, steps }: Session, state: State): void {
	const parts = steps.flatMap((step) => {
		const done = state.steps[step.name];
		if (!done) return [`## ${step.title}: not done`, ""];
		const log = Object.keys(done.files).find((f) => f.endsWith("log.txt"));
		const lines = readFileSync(join(work, log as string), "utf8").split("\n");
		return [`## ${step.title}`, ...lines.filter((l) => step.keep.test(l)), ""];
	});
	writeFileSync(join(work, "summary.txt"), parts.join("\n"));
}

/** Tell the person once that nothing needs them any more. */
function leaving(say: Session["say"]) {
	let told: number | undefined;
	const tell = () => {
		if (told !== undefined) return;
		say(
			`You can leave now. After ${LEAVE_S} seconds, a key or the pointer stops the session.`,
		);
		told = Date.now();
	};
	const watcher = ({ leave }: SessionStep) => {
		let left = leave?.count ?? 0;
		if (left === 0) tell();
		return (line: string) => {
			if (leave?.line.test(line) && --left === 0) tell();
		};
	};
	return { watcher, left: () => told };
}

/** The watch of a whole session. A disturbance ends the running step, whose cleanup still runs. */
function guarded(watch: Watch, left: () => number | undefined) {
	let why = "";
	let running: ChildProcess | undefined;
	const end = watch(left, (reason) => {
		why = reason;
		running?.kill("SIGTERM");
	});
	const throwIfDisturbed = () => {
		throwIfInterrupted();
		if (why) throw new Error(why);
	};
	return {
		end,
		started: (child: ChildProcess) => {
			running = child;
		},
		throwIfDisturbed,
		confirm: async () => {
			throwIfDisturbed();
			await end.confirm?.();
			throwIfDisturbed();
		},
	};
}

/** Run every step that is not done and return why each open one has no result. */
export async function runSession(session: Session): Promise<string[]> {
	const state = readState(session);
	const { watcher, left } = leaving(session.say);
	const guard = guarded(session.watch, left);
	try {
		return await runSteps(session, state, watcher, guard);
	} finally {
		guard.end();
	}
}

async function runSteps(
	session: Session,
	state: State,
	watcher: ReturnType<typeof leaving>["watcher"],
	guard: ReturnType<typeof guarded>,
): Promise<string[]> {
	const { work, steps, check, say } = session;
	const open: string[] = [];
	for (const [i, step] of steps.entries()) {
		const place = `Part ${i + 1} of ${steps.length}`;
		if (state.steps[step.name]) {
			say(`${place} is already done: ${step.title}.`);
			continue;
		}
		const before = await check(state.display);
		await guard.confirm();
		state.display ??= before.display;
		writeState(work, state);
		say(`${place}: ${step.title}, about ${step.minutes} minutes.`);
		if (step.ask) say(step.ask);
		const dir = freshDir(work, step.name);
		const path = join(dir, "log.txt");
		const started = new Date().toISOString();
		const status = await execute(
			step.command(dir),
			path,
			watcher(step),
			guard.started,
		);
		guard.throwIfDisturbed();
		const why = missingResult(step, dir, status, readFileSync(path, "utf8"));
		if (why) {
			open.push(`${step.title}: ${why}`);
			say(`${place} has no result. ${why}`);
			continue;
		}
		const after = await check(state.display);
		await guard.confirm();
		state.steps[step.name] = {
			started,
			ended: new Date().toISOString(),
			before,
			after,
			files: Object.fromEntries(
				[...step.files, "log.txt"].map((name) => [
					relative(work, join(dir, name)),
					sha256(readFileSync(join(dir, name))),
				]),
			),
		};
		writeState(work, state);
		writeSummary(session, state);
	}
	say(
		open.length === 0
			? `Finished. The results are in ${work}`
			: `${open.length} of ${steps.length} parts have no result. ${AGAIN}`,
	);
	return open;
}
