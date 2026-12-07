// One core's replay of every stream at every chunking (`_docs/16-rebuild.md`
// → VT core replay). A driver process that does not exit 0 is a result, not
// an abort: its exit status, or 128 plus the signal number when a signal ended
// it, and its signal and panic line are recorded for that chunking, and the
// run goes on with the next chunking and stream.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./host";
import { CHUNKINGS, chunkOps, encodeOps } from "./replay-chunk";
import { normalizeState, type State, stateDigest } from "./replay-compare";
import type { CoreRun } from "./replay-record";
import { type ReplayStream, STREAMS } from "./replay-streams";

/** A driver run that does not finish within this long is ended and recorded as a crash. */
const DRIVER_TIMEOUT_MS = 10 * 60 * 1000;

export interface DriverOutcome {
	/** The exit status, or 128 plus the signal number when a signal ended the process. */
	exit: number;
	/** For a process that did not exit 0: the signal or exit status, and the library's panic line when it printed one. */
	crash: string | null;
}

/** The outcome of one driver process from its spawn result. */
export function driverOutcome(r: {
	status: number | null;
	signal: string | null;
	stderr: string;
	timedOut?: boolean;
}): DriverOutcome {
	const signal = r.signal as keyof typeof constants.signals | null;
	const exit =
		r.status ?? (signal ? 128 + (constants.signals[signal] ?? 0) : -1);
	if (exit === 0) return { exit, crash: null };
	const how = r.timedOut
		? `timed out after ${DRIVER_TIMEOUT_MS / 1000} s`
		: signal
			? String(signal)
			: `exit ${exit}`;
	const panic = /^panic: .*$/m.exec(r.stderr)?.[0];
	return { exit, crash: panic ? `${how}: ${panic.slice(0, 200)}` : how };
}

/** Run one driver on one ops file. */
export function runDriver(
	driver: string,
	file: string,
): DriverOutcome & { stdout: string } {
	const r = spawnSync(driver, ["screen", file], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
		timeout: DRIVER_TIMEOUT_MS,
	});
	const timedOut =
		(r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
	if (r.error && !timedOut) throw r.error;
	return {
		...driverOutcome({
			status: r.status,
			signal: r.signal,
			stderr: r.stderr ?? "",
			timedOut,
		}),
		stdout: r.stdout ?? "",
	};
}

/** Feed every stream at every chunking to one core's driver; a crash is recorded for its chunking and the run goes on. */
export function replayCore(
	driver: string,
	dir: string,
	label: string,
	streams: ReplayStream[] = STREAMS,
): Record<string, CoreRun> {
	const out: Record<string, CoreRun> = {};
	for (const s of streams) {
		const runs: CoreRun = {
			state: null,
			digests: {},
			exits: {},
			differing: {},
		};
		const crashes: Record<string, string> = {};
		const states: Record<string, State> = {};
		for (const c of CHUNKINGS) {
			const file = join(dir, `${label}-${s.name}-${c.name}.yrp`);
			writeFileSync(file, encodeOps(s.cols, s.rows, chunkOps(s, c)));
			const r = runDriver(driver, file);
			runs.exits[c.name] = r.exit;
			if (r.crash !== null) {
				crashes[c.name] = r.crash;
				runs.digests[c.name] = null;
				continue;
			}
			const state = normalizeState(r.stdout);
			runs.digests[c.name] = stateDigest(state);
			states[c.name] = state;
		}
		runs.state = states.whole ?? null;
		for (const [c, state] of Object.entries(states))
			if (runs.digests[c] !== runs.digests.whole) runs.differing[c] = state;
		if (Object.keys(crashes).length > 0) runs.crashes = crashes;
		out[s.name] = runs;
	}
	return out;
}
