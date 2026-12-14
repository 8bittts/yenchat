// The runtime capture's cleanup registry (`_docs/16-rebuild.md` → Captures).
//
// The harness waits synchronously, so a JavaScript signal handler in it runs
// only after the whole run returns. The capture therefore runs as a child of
// a small supervisor that stays on the event loop. The child writes each
// cleanup step and its data to a plan file as it acquires the resource, and
// runs each step itself on the normal path, which marks it done. When a
// signal (SIGINT, SIGTERM, SIGHUP) reaches the supervisor, or the child ends
// without finishing, the supervisor ends the child and runs every step that
// is not done, in the same order, each once and each on its own: one step's
// error is recorded and the later steps still run. A signal exits 128 + its
// number.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { unregisterUnder } from "./app-registration";
import {
	type Identity,
	procIdentity,
	restoreVerifyDomain,
	sameProcess,
	stopRecorded,
} from "./capture-safety";
import { isFixtureHome } from "./fixture-shell";

/** The order of the normal path: the copy stops before its domain is restored. */
export const CLEANUP_ORDER = [
	"end-handoffs",
	"stop-copy",
	"end-sampler",
	"restore-domain",
	"remove-fixture-home",
	"unregister",
] as const;
export type CleanupStep = (typeof CLEANUP_ORDER)[number];

interface PlanEntry {
	data: unknown;
	done: boolean;
	error: string | null;
}
type Plan = Partial<Record<CleanupStep, PlanEntry>>;
// biome-ignore lint/suspicious/noExplicitAny: each step reads its own data shape.
export type Executors = Partial<Record<CleanupStep, (data: any) => void>>;

const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

export class CleanupRegistry {
	private errors: string[] = [];

	constructor(
		readonly path: string,
		private executors: Executors,
	) {}

	private load(): Plan {
		return existsSync(this.path)
			? (JSON.parse(readFileSync(this.path, "utf8")) as Plan)
			: {};
	}

	private save(plan: Plan): void {
		const tmp = `${this.path}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(plan, null, 2)}\n`);
		renameSync(tmp, this.path);
	}

	/** Record a step and its data, or replace the data of a step not yet run. */
	register(step: CleanupStep, data: unknown): void {
		const plan = this.load();
		if (plan[step]?.done) return;
		plan[step] = { data, done: false, error: null };
		this.save(plan);
	}

	/**
	 * Run a registered step once, with `run` on the normal path or the
	 * registry's executor; record and return its error, never throw.
	 */
	run(step: CleanupStep, run?: (data: unknown) => void): string | null {
		const plan = this.load();
		const entry = plan[step];
		if (!entry || entry.done) return null;
		const exec = run ?? this.executors[step];
		let error: string | null = null;
		try {
			if (!exec) throw new Error("no executor");
			exec(entry.data);
		} catch (e) {
			error = `${step}: ${(e as Error).message}`;
			this.errors.push(error);
		}
		const after = this.load();
		after[step] = { data: after[step]?.data ?? entry.data, done: true, error };
		this.save(after);
		return error;
	}

	/**
	 * Run steps of the normal path in turn, each on its own; refuse a list
	 * out of CLEANUP_ORDER's order before running any.
	 */
	runEach(steps: [CleanupStep, () => void][]): string[] {
		const at = steps.map(([step]) => CLEANUP_ORDER.indexOf(step));
		if (at.some((n, i) => i > 0 && n <= (at[i - 1] ?? -1)))
			throw new Error(
				`cleanup steps ${steps.map(([s]) => s).join(", ")} are out of order`,
			);
		const errors: string[] = [];
		for (const [step, fn] of steps) {
			const error = this.run(step, fn);
			if (error) errors.push(error);
		}
		return errors;
	}

	/** Every registered step not yet done, in order, each on its own. */
	runRemaining(): { step: CleanupStep; error: string | null }[] {
		const plan = this.load();
		const out: { step: CleanupStep; error: string | null }[] = [];
		for (const step of CLEANUP_ORDER) {
			if (!plan[step] || plan[step]?.done) continue;
			out.push({ step, error: this.run(step) });
		}
		return out;
	}

	firstError(): string | null {
		return this.errors[0] ?? null;
	}
}

/**
 * Run the capture as a child and clean up after it: on a signal, end the
 * child, then run what it left; also when it ends without finishing.
 */
export async function superviseCleanup(opts: {
	argv: string[];
	plan: string;
	executors: Executors;
	log?: (line: string) => void;
}): Promise<number> {
	const log = opts.log ?? ((line: string) => console.log(line));
	const child = Bun.spawn(opts.argv, {
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	});
	let received: keyof typeof SIGNALS | null = null;
	const handlers = Object.keys(SIGNALS).map((name) => {
		const signal = name as keyof typeof SIGNALS;
		const handler = () => {
			if (received) return;
			received = signal;
			log(`RAN|runtime-cleanup|signal=${signal} child=${child.pid}`);
			child.kill("SIGTERM");
		};
		process.on(signal, handler);
		return [signal, handler] as const;
	});
	const code = await child.exited;
	const ran = new CleanupRegistry(opts.plan, opts.executors).runRemaining();
	for (const { step, error } of ran)
		log(
			`RAN|runtime-cleanup|step=${step} by=supervisor error=${error ?? "none"}`,
		);
	for (const [signal, handler] of handlers) process.off(signal, handler);
	if (received) return 128 + SIGNALS[received as keyof typeof SIGNALS];
	// A step left for the supervisor after a zero exit is a harness fault.
	if (ran.length > 0 && code === 0) return 1;
	return code ?? 1;
}

/** A process as the capture recorded it. */
export type RecordedProc = { pid: number } & Identity;

/** The pid's identity now, as a recorded entry; null when it does not run. */
export function recordProc(pid: number): RecordedProc | null {
	const id = pid > 0 ? procIdentity(pid) : null;
	return id ? { pid, ...id } : null;
}

/**
 * SIGTERM each entry that still runs as recorded and wait up to `boundMs`;
 * return the entries still running as recorded.
 */
export function endRecorded(
	entries: RecordedProc[],
	boundMs: number,
): RecordedProc[] {
	stopRecorded(entries, {
		identity: procIdentity,
		term: (pid) => process.kill(pid, "SIGTERM"),
	});
	const running = () =>
		entries.filter((e) => sameProcess(e, procIdentity(e.pid)));
	const deadline = Date.now() + boundMs;
	while (Date.now() < deadline && running().length > 0) Bun.sleepSync(100);
	return running();
}

/**
 * The descendants of a recorded copy, each with its identity now; none when
 * the pid no longer runs the recorded copy.
 */
export function copyDescendants(copy: RecordedProc): RecordedProc[] {
	if (!sameProcess(copy, procIdentity(copy.pid))) return [];
	const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid="], {
		encoding: "utf8",
	});
	const table = listed.stdout
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(\d+)/.exec(line))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]) }));
	const found: RecordedProc[] = [];
	let frontier = [copy.pid];
	while (frontier.length > 0) {
		const next = table.filter((p) => frontier.includes(p.ppid));
		for (const p of next) {
			const entry = recordProc(p.pid);
			if (entry) found.push(entry);
		}
		frontier = next.map((p) => p.pid);
	}
	return found;
}

/** Two recorded lists as one, each pid once, the first list's entry kept. */
export function mergeRecorded(
	a: RecordedProc[],
	b: RecordedProc[],
): RecordedProc[] {
	return [...a, ...b.filter((e) => !a.some((x) => x.pid === e.pid))];
}

/**
 * After the copy ended: give its recorded descendants `graceMs` to exit on
 * their own and count those still running as recorded, then end them by pid
 * and return any that outlast `boundMs`. The count is what the copy left; the
 * ending makes sure no probe shell outlives the run.
 */
export function endLeftovers(
	recorded: RecordedProc[],
	graceMs: number,
	boundMs: number,
): { leftAfterGrace: number; stillRunning: RecordedProc[] } {
	const running = () =>
		recorded.filter((e) => sameProcess(e, procIdentity(e.pid)));
	const deadline = Date.now() + graceMs;
	while (Date.now() < deadline && running().length > 0) Bun.sleepSync(100);
	const left = running();
	return {
		leftAfterGrace: left.length,
		stillRunning: left.length > 0 ? endRecorded(left, boundMs) : [],
	};
}

/** What remove-fixture-home needs; `keep` holds it for an unowned holder. */
export interface FixtureHomeData {
	home: string;
	out: string;
	runDir: string;
	keep: boolean;
}

/** Copy the probe output beside the run, then remove the fixture home unless held. */
export function removeFixtureHome(d: FixtureHomeData): void {
	const kept = join(d.runDir, "fixture-out");
	if (existsSync(d.out) && !existsSync(kept)) {
		const copied = spawnSync("/usr/bin/ditto", [d.out, kept]);
		if (copied.status !== 0)
			throw new Error(
				`ditto of the probe output exited ${String(copied.status)}`,
			);
	}
	if (d.keep)
		throw new Error(
			`the fixture home ${d.home} is kept: a process the run does not own held its files`,
		);
	if (!isFixtureHome(d.home))
		throw new Error(`${d.home} is not a fixture home; nothing removed`);
	rmSync(d.home, { recursive: true, force: true });
}

/** The supervisor's steps for the runtime capture; each checks pids first. */
export function captureExecutors(): Executors {
	return {
		"end-handoffs": (d: { owned: RecordedProc[] }) => {
			const left = endRecorded(d.owned, 30000);
			if (left.length > 0)
				throw new Error(
					`hand-off pids ${left.map((e) => e.pid).join(", ")} still run`,
				);
		},
		"stop-copy": (d: { copy: RecordedProc | null; trees: RecordedProc[] }) => {
			// The copy's tree now, read before the copy goes: a run stopped
			// before its probe snapshot has recorded only the copy.
			const tree = mergeRecorded(
				d.trees,
				d.copy ? copyDescendants(d.copy) : [],
			);
			const copy = d.copy ? endRecorded([d.copy], 20000) : [];
			const left = [...copy, ...endLeftovers(tree, 5000, 15000).stillRunning];
			if (left.length > 0)
				throw new Error(
					`copy pids ${left.map((e) => e.pid).join(", ")} still run`,
				);
		},
		"end-sampler": (d: { sampler: RecordedProc | null }) => {
			if (d.sampler && endRecorded([d.sampler], 3000).length > 0)
				throw new Error(`sampler pid ${d.sampler.pid} still runs`);
		},
		"restore-domain": (d: {
			backup: string;
			existed: "present" | "absent";
		}) => {
			if (!restoreVerifyDomain(d.backup, d.existed))
				throw new Error("the verify domain does not match its backup");
		},
		"remove-fixture-home": (d: FixtureHomeData) => removeFixtureHome(d),
		unregister: (d: { dirs: string[] }) => {
			for (const dir of d.dirs) if (existsSync(dir)) unregisterUnder(dir);
		},
	};
}
