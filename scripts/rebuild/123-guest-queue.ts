#!/usr/bin/env bun
// Every guest record of a new signed candidate from one command
// (`_docs/16-rebuild.md` → One command for every guest record). It only calls
// the generators, one at a time, with the flags they take by hand; a step is
// done when its generator exits 0, says so, and leaves a record that names the
// candidate. Started again with the same --work, it goes on after the last
// good step.
//
// Usage:
//   bun scripts/rebuild/123-guest-queue.ts --ssh <target> --forbid <user>,<host>
//     --work <dir> --tar <signed tar> --verify <YENVerify.app> --release <YEN.app>
//     [--keep-going]
//   bun scripts/rebuild/123-guest-queue.ts --status --work <dir>
//
// It stops at the first step that fails. With `--keep-going` it runs the other
// steps too, except a judge whose records are not all there, and then fails
// with every failure listed.
//
// A file named `stop` in the work folder ends the queue before its next step.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { forbidFromArgs, withoutPrivateTokens } from "./17-guest-evaluation";
import type { CandidateIdentity } from "./lib/candidate-builds";
import { appSource, assertVerifyCopy } from "./lib/capture-input";
import { RECORDS } from "./lib/guest-auto";
import { AUTO_DIR } from "./lib/guest-auto-check";
import { guestCapturePath } from "./lib/guest-capture";
import { CONFIG_RECORD } from "./lib/guest-config-check";
import { PATH_RECORD, PATH_RUN } from "./lib/guest-config-path";
import { PC_RECORDS, PC_RUNS } from "./lib/guest-pane-contracts";
import { PRIVACY_RECORD } from "./lib/guest-privacy-check";
import { ssh, validSshTarget } from "./lib/guest-remote";
import { SD_RECORDS, SD_RUNS } from "./lib/guest-session-dir";
import { usesCandidate } from "./lib/guest-sessions-check";
import { SESSION_RUNS, SESSIONS_DIR } from "./lib/guest-sessions-plan";
import { TW_RECORDS, TW_RUNS } from "./lib/guest-telemetry-watch";
import { GT_RECORDS, GT_RUNS } from "./lib/guest-tests";
import {
	argValue,
	checkWorkDir,
	REPO_ROOT,
	run as runCommand,
} from "./lib/host";
import { hostInputs } from "./lib/host-inputs";
import { OFFLINE_RECORD } from "./lib/offline-matrix";
import { SIGNED_RECEIPT, signedCandidate } from "./lib/signed-candidate";

/** A guest run starts when the guest host's load is under this in 2 readings a minute apart. */
export const LOAD_LIMIT = 8;
const LOAD_READINGS = 2;
const LOAD_WAIT_SECONDS = 60;
const LOAD_WAITS = 60;

export interface QueueStep {
	id: string;
	/** The generator and its flags, without `--work`. */
	argv: string[];
	where: "guest" | "local";
	/** The record a run writes; a judge has none and runs every time. */
	record?: string;
	/** How the record names the candidate. */
	names?: string;
	/** The steps whose records a judge reads; it does not run while one is missing. */
	reads?: string[];
}

export interface Given {
	ssh: string;
	forbid: string;
	tar: string;
	verify: string;
	release: string;
}

type Candidate = Pick<
	CandidateIdentity,
	"tar_sha256" | "commit" | "info_commit" | "executable_sha256"
>;

const script = (name: string) => `scripts/rebuild/${name}`;

/** Every run whose record names the candidate, then every judge of those records. */
export function queueSteps(c: Candidate, given: Given): QueueStep[] {
	const remote = ["--ssh", given.ssh, "--forbid", given.forbid];
	const tar = ["--tar", given.tar];
	const verify = ["--verify", given.verify];
	const guest = (
		id: string,
		argv: string[],
		record: string,
		names: string,
	): QueueStep => ({
		id,
		argv: [script(argv[0] as string), ...argv.slice(1), ...remote],
		where: "guest",
		record,
		names,
	});
	const table = (
		generator: string,
		runs: object,
		dir: string,
		app: string[],
		names: string,
	) =>
		Object.keys(runs).map((id) =>
			guest(id, [generator, "--run", id, ...app], `${dir}/${id}.json`, names),
		);
	const capture = (sessionsOn: boolean, shell: "zsh" | "bash") => {
		const record = guestCapturePath("candidate", sessionsOn, shell);
		return guest(
			basename(record, ".json"),
			[
				"102-guest-runtime-capture.ts",
				"--run",
				"--app",
				"candidate",
				...(sessionsOn ? ["--sessions", "on"] : []),
				...(shell === "bash" ? ["--entry-shell", "bash"] : []),
				...verify,
			],
			record,
			c.info_commit,
		);
	};
	const judge = (
		reads: string[],
		generator: string,
		...flags: string[]
	): QueueStep => ({
		id: ["judge", basename(generator, ".ts"), ...flags]
			.join("-")
			.replace("---", "-"),
		argv: [script(generator), ...flags, "--forbid", given.forbid],
		where: "local",
		reads,
	});
	const runs: QueueStep[] = [
		...table(
			"99-guest-sessions.ts",
			Object.fromEntries(
				Object.entries(SESSION_RUNS).filter(([, plan]) => usesCandidate(plan)),
			),
			SESSIONS_DIR,
			tar,
			c.tar_sha256,
		),
		...table(
			"104-guest-pane-contracts.ts",
			PC_RUNS,
			PC_RECORDS,
			verify,
			c.info_commit,
		),
		...table(
			"105-guest-telemetry-watch.ts",
			TW_RUNS,
			TW_RECORDS,
			verify,
			c.info_commit,
		),
		...table(
			"106-guest-session-dir.ts",
			SD_RUNS,
			SD_RECORDS,
			verify,
			c.info_commit,
		),
		...Object.entries(RECORDS).map(([record, { run, repeat }]) =>
			guest(
				record,
				[
					"13-guest-automation.ts",
					"--run",
					run,
					"--repeat",
					String(repeat),
					...tar,
				],
				`${AUTO_DIR}/${record}.json`,
				c.tar_sha256,
			),
		),
		capture(false, "zsh"),
		capture(true, "zsh"),
		capture(false, "bash"),
		guest(
			"isolation",
			[
				"101-guest-isolation.ts",
				"--run",
				...verify,
				"--release",
				given.release,
			],
			"rebuild/guest/isolation/candidate.json",
			c.executable_sha256,
		),
		...table("119-guest-tests.ts", GT_RUNS, GT_RECORDS, tar, c.tar_sha256),
		{
			id: "offline-matrix",
			argv: [script("100-offline-matrix.ts"), "--run"],
			where: "local",
			record: OFFLINE_RECORD,
			names: c.commit,
		},
		guest(
			"privacy",
			["12-guest-privacy.ts", "--run", ...tar],
			PRIVACY_RECORD,
			c.tar_sha256,
		),
		guest(
			"config",
			["98-guest-config.ts", "--run", ...tar],
			CONFIG_RECORD,
			c.tar_sha256,
		),
		guest(
			PATH_RUN,
			["131-guest-config-path.ts", "--run", PATH_RUN, ...tar],
			PATH_RECORD,
			c.tar_sha256,
		),
		guest(
			"upgrade",
			["103-guest-upgrade.ts", "--run", ...tar],
			"rebuild/guest/upgrade/up-install.json",
			c.tar_sha256,
		),
	];
	const by = (generator: string) =>
		runs.filter((s) => s.argv[0] === script(generator)).map((s) => s.id);
	const captures = by("102-guest-runtime-capture.ts");
	const own = (generator: string, ...flags: string[]) =>
		judge(by(generator), generator, ...flags);
	return [
		...runs,
		own("99-guest-sessions.ts"),
		own("104-guest-pane-contracts.ts"),
		own("105-guest-telemetry-watch.ts"),
		judge(
			[
				...by("106-guest-session-dir.ts"),
				"se-cli-contracts",
				"se-cli-contracts-control",
			],
			"106-guest-session-dir.ts",
		),
		own("13-guest-automation.ts"),
		own("102-guest-runtime-capture.ts", "--check"),
		judge(captures, "13-runtime-capture-rows.ts", "--apply"),
		judge(captures, "13-runtime-capture-rows.ts", "--check"),
		own("101-guest-isolation.ts", "--check"),
		own("119-guest-tests.ts"),
		judge(
			["offline-matrix", ...by("13-guest-automation.ts")],
			"100-offline-matrix.ts",
		),
		own("12-guest-privacy.ts", "--check"),
		own("98-guest-config.ts"),
		own("131-guest-config-path.ts"),
		own("103-guest-upgrade.ts", "--check"),
		judge([], "124-row-waits.ts"),
	];
}

export interface QueueRun {
	root: string;
	work: string;
	tar_sha256: string;
	steps: QueueStep[];
	/** Go on past a failed step; the queue still fails at its end. */
	keepGoing: boolean;
	/** The guest host's user and host names, which no log or message may hold. */
	names: string[];
	/** The guest host's 1-minute load, or null when it cannot be read. */
	readLoad: () => number | null;
	sleep: (seconds: number) => void;
	say: (line: string) => void;
}

interface StepState {
	state: "done" | "failed";
	tar_sha256: string;
	line: string;
	seconds: number;
}

const runningFile = (q: QueueRun) => join(q.work, "state", "running.json");
const stateFile = (q: QueueRun, id: string) =>
	join(q.work, "state", `${id}.json`);
const readJson = <T>(path: string): T | null =>
	existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;

function namesCandidate(q: QueueRun, step: QueueStep): boolean {
	if (step.record === undefined) return true;
	const path = join(q.root, step.record);
	return (
		existsSync(path) &&
		readFileSync(path, "utf8").includes(JSON.stringify(step.names))
	);
}

/** A step's own state for this candidate, or null when it has to run. */
function stateOf(q: QueueRun, step: QueueStep): StepState | null {
	const s = readJson<StepState>(stateFile(q, step.id));
	if (s?.tar_sha256 !== q.tar_sha256) return null;
	return s.state === "done" && !namesCandidate(q, step) ? null : s;
}

const writtenAt = (q: QueueRun, step: QueueStep): number | null =>
	step.record !== undefined && existsSync(join(q.root, step.record))
		? statSync(join(q.root, step.record)).mtimeMs
		: null;

/** Why a step that exited 0 is not done, or null; several generators exit 0 beside their own findings. */
function unproven(
	q: QueueRun,
	step: QueueStep,
	receipts: string[],
	before: number | null,
): string | null {
	if (receipts.length === 0) return "no RAN| line";
	const text = receipts.join("\n");
	if (step.where === "guest" && !text.includes("deleted=true"))
		return "the clone was not deleted";
	const findings = /\bfindings=([1-9]\d*)/.exec(text)?.[1];
	if (findings) return `its own judge has ${findings} findings`;
	if (step.record === undefined) return null;
	const after = writtenAt(q, step);
	if (after === null || after === before)
		return `${step.record} was not written`;
	return namesCandidate(q, step)
		? null
		: `${step.record} does not name the candidate`;
}

/** The lines in which a failed generator says why, or its last lines. */
function ownWords(output: string): string[] {
	const lines = output.split("\n").filter((l) => l.trim() !== "");
	const why = lines.filter((l) =>
		/^(?:error: |FAILS?\b|FINDING|stopped=)/.test(l),
	);
	return why.length > 0 ? why : lines.slice(-5);
}

/** Runs one step and stores its state; returns why it is not done, or null. */
function runStep(q: QueueRun, step: QueueStep): string | null {
	const number =
		1 +
		readdirSync(join(q.work, "logs")).filter((f) =>
			new RegExp(`^${step.id}\\.\\d+\\.log$`).test(f),
		).length;
	const argv = [...step.argv];
	if (step.record !== undefined) {
		const dir = join(q.work, "runs", `${step.id}.${number}`);
		mkdirSync(dir, { recursive: true });
		argv.push("--work", dir);
	}
	const before = writtenAt(q, step);
	const start = Date.now();
	const r = runCommand(process.execPath, argv, { cwd: q.root });
	const output = withoutPrivateTokens(`${r.stdout}\n${r.stderr}`, q.names);
	const log = join(q.work, "logs", `${step.id}.${number}.log`);
	writeFileSync(log, output);
	const receipts = output.split("\n").filter((l) => l.startsWith("RAN|"));
	const why =
		r.status === 0
			? unproven(q, step, receipts, before)
			: `exit ${r.status ?? "by a signal"}`;
	const state: StepState = {
		state: why === null ? "done" : "failed",
		tar_sha256: q.tar_sha256,
		line: why ?? (receipts.at(-1) as string),
		seconds: Math.round((Date.now() - start) / 1000),
	};
	writeFileSync(stateFile(q, step.id), canonicalJson(state));
	if (why === null) {
		q.say(`${step.id} ${state.seconds} s ${state.line}`);
		return null;
	}
	for (const line of ownWords(output)) q.say(line);
	q.say(`log: ${log}`);
	return why;
}

/** Waits until the guest host is calm; returns why it gave up, or null. */
function loadGate(q: QueueRun): string | null {
	let calm = 0;
	for (let waits = 0; ; waits += 1) {
		const load = q.readLoad();
		calm = load !== null && load < LOAD_LIMIT ? calm + 1 : 0;
		if (calm === LOAD_READINGS) return null;
		if (waits === LOAD_WAITS)
			return `the guest host's load stayed at or above ${LOAD_LIMIT} for ${(LOAD_WAITS * LOAD_WAIT_SECONDS) / 60} minutes; last reading ${load ?? "failed"}`;
		q.sleep(LOAD_WAIT_SECONDS);
	}
}

interface Running {
	step: string;
	pid: number;
	started: number;
}

/** The queue that runs in this work folder now, or null. */
function runningNow(q: QueueRun): Running | null {
	const r = readJson<Running>(runningFile(q));
	if (!r) return null;
	try {
		process.kill(r.pid, 0);
		return r;
	} catch {
		return null;
	}
}

const isDone = (q: QueueRun, step: QueueStep) =>
	step.record !== undefined && stateOf(q, step)?.state === "done";

/** Runs one step after the load gate; returns why it is not done, or null. */
function attempt(q: QueueRun, step: QueueStep): string | null {
	const mark: Running = {
		step: step.id,
		pid: process.pid,
		started: Date.now(),
	};
	writeFileSync(runningFile(q), canonicalJson(mark));
	return (step.where === "guest" ? loadGate(q) : null) ?? runStep(q, step);
}

/** The steps a judge reads that are not done. */
const missing = (q: QueueRun, step: QueueStep) =>
	(step.reads ?? []).filter(
		(id) => !q.steps.some((s) => s.id === id && isDone(q, s)),
	);

/** Runs the steps that are not done, in order; 0 only when every step is. */
export function runQueue(q: QueueRun): number {
	for (const dir of ["logs", "runs", "state"])
		mkdirSync(join(q.work, dir), { recursive: true });
	const other = runningNow(q);
	if (other) {
		q.say(
			`STOPPED|guest-queue|another queue runs in this folder: pid ${other.pid}`,
		);
		return 1;
	}
	const failed: string[] = [];
	const skipped: string[] = [];
	const list = () => {
		for (const f of failed) q.say(`FAILED|guest-queue|${f}`);
		for (const s of skipped) q.say(`SKIPPED|guest-queue|${s}`);
	};
	const stop = (why: string) => {
		list();
		q.say(`STOPPED|guest-queue|${why}`);
		return 1;
	};
	let ran = 0;
	try {
		for (const step of q.steps.filter((s) => !isDone(q, s))) {
			const at = `step=${step.id}`;
			if (existsSync(join(q.work, "stop")))
				return stop(`${at} the stop file is present`);
			const absent = missing(q, step);
			if (absent.length > 0) {
				skipped.push(`${at} waits for ${absent.join(", ")}`);
				continue;
			}
			const why = attempt(q, step);
			if (why === null) ran += 1;
			else if (q.keepGoing) failed.push(`${at} ${why}`);
			else return stop(`${at} ${why}`);
		}
	} finally {
		rmSync(runningFile(q), { force: true });
	}
	const total = q.steps.length;
	if (failed.length + skipped.length > 0) {
		list();
		q.say(
			`FAIL|guest-queue|steps=${total} done=${total - failed.length - skipped.length} failed=${failed.length} skipped=${skipped.length}`,
		);
		return 1;
	}
	q.say(
		`RAN|guest-queue|steps=${total} ran=${ran} kept=${total - ran} tar=${q.tar_sha256.slice(0, 12)}`,
	);
	return 0;
}

/** One line for each step, then the counts; it reads only the work folder and the records. */
export function statusLines(q: QueueRun): string[] {
	const running = runningNow(q);
	const width = Math.max(...q.steps.map((s) => s.id.length));
	const count = { done: 0, failed: 0, waiting: 0 };
	const lines = q.steps.map((step, i) => {
		const s = stateOf(q, step);
		const state = s?.state ?? "waiting";
		count[state] += 1;
		const said =
			running?.step === step.id
				? `running  ${Math.round((Date.now() - running.started) / 1000)} s`
				: `${state.padEnd(8)} ${s?.line ?? ""}`;
		return `${String(i + 1).padStart(3)} ${step.id.padEnd(width)} ${said}`.trimEnd();
	});
	return [
		...lines,
		`done=${count.done} failed=${count.failed} waiting=${count.waiting} of ${q.steps.length}`,
	];
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

function verifyFindings(verify: string, c: Candidate): string[] {
	if (!existsSync(join(verify, "Contents/Info.plist")))
		return [`no verify copy at ${verify}`];
	try {
		assertVerifyCopy(verify);
	} catch (e) {
		return [reason(e)];
	}
	const commit = appSource(verify).yen_commit;
	return commit === c.info_commit
		? []
		: [`the verify copy is of commit ${commit}, not ${c.info_commit}`];
}

function releaseFindings(release: string, c: Candidate): string[] {
	const exe = join(release, "Contents/MacOS/yen");
	if (!existsSync(exe)) return [`no release copy at ${release}`];
	return sha256(readFileSync(exe)) === c.executable_sha256
		? []
		: ["the release copy's executable is not the signed candidate's"];
}

/** Why the queue must not start: each reason would cost guest hours before a generator or a judge found it. */
function refusals(c: CandidateIdentity, given: Given, work: string): string[] {
	const out: string[] = [];
	if (!validSshTarget(given.ssh)) out.push("--ssh must be host or user@host");
	if (given.forbid.split(",").filter(Boolean).length < 2)
		out.push("--forbid needs <guest-host user>,<guest-host name>");
	// 100 refuses such a folder, which holds its own.
	if (work.includes("scratch"))
		out.push('--work must not hold the word "scratch"');
	const kept = runCommand("git", [
		"status",
		"--porcelain",
		"--",
		"rebuild/build/candidate",
	]);
	if (kept.status !== 0 || kept.stdout !== "")
		out.push("rebuild/build/candidate differs from the commit");
	if (hostInputs(REPO_ROOT).sha256 !== c.host_inputs.sha256)
		out.push("this tree's host inputs are not the signed candidate's");
	if (
		!existsSync(given.tar) ||
		sha256(readFileSync(given.tar)) !== c.tar_sha256
	)
		out.push(
			`the tar is not the signed copy that ${SIGNED_RECEIPT} names: ${c.tar_sha256}`,
		);
	out.push(
		...verifyFindings(given.verify, c),
		...releaseFindings(given.release, c),
	);
	return out;
}

/** The guest host's 1-minute load; null when ssh fails or hangs, or the reading is no load. */
export function hostLoad(target: string, seconds = 60): number | null {
	try {
		const r = ssh(target, "sysctl -n vm.loadavg", undefined, seconds);
		const load = /^\{ (\d+[.,]\d+) /.exec(r.stdout)?.[1];
		return r.status === 0 && load ? Number(load.replace(",", ".")) : null;
	} catch {
		return null;
	}
}

function main(): number {
	const work = checkWorkDir(argValue("--work"));
	const candidate = signedCandidate(REPO_ROOT);
	const given: Given = {
		ssh: argValue("--ssh") ?? "",
		forbid: forbidFromArgs().join(","),
		tar: argValue("--tar") ?? "",
		verify: argValue("--verify") ?? "",
		release: argValue("--release") ?? "",
	};
	const q: QueueRun = {
		root: REPO_ROOT,
		work,
		tar_sha256: candidate.tar_sha256,
		steps: queueSteps(candidate, given),
		keepGoing: process.argv.includes("--keep-going"),
		names: [...forbidFromArgs(), ...given.ssh.split("@")],
		readLoad: () => hostLoad(given.ssh),
		sleep: (seconds) => Bun.sleepSync(seconds * 1000),
		say: (line) => console.log(line),
	};
	if (process.argv.includes("--status")) {
		for (const line of statusLines(q)) console.log(line);
		return 0;
	}
	const refused = refusals(candidate, given, work);
	for (const why of refused) console.error(`REFUSED|${why}`);
	return refused.length > 0 ? 1 : runQueue(q);
}

if (import.meta.main) process.exit(main());
