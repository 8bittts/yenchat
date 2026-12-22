// Process steps of a clean-root build: each runs under a disk guard with its
// whole output in a log, and passes only on exit 0 plus its positive marker.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DISK_FLOOR_EXIT, DISK_FLOOR_KB, DISK_WATCHDOG } from "./disk-guard";

export interface StepRecord {
	step: string;
	marker: string;
}

/**
 * Run one command under the disk guard with its output in <logs>/<label>.log.
 * A non-zero exit, a stop at the floor, or a missing marker line throws.
 */
export function guardedStep(
	label: string,
	cmd: string,
	args: string[],
	opts: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		logs: string;
		marker: RegExp | null;
	},
): string {
	const r = spawnSync(
		"/bin/bash",
		["-c", DISK_WATCHDOG, "watchdog", String(DISK_FLOOR_KB), cmd, ...args],
		{
			cwd: opts.cwd,
			env: opts.env,
			encoding: "utf8",
			maxBuffer: 1024 * 1024 * 1024,
		},
	);
	if (r.error) throw r.error;
	const text = `${r.stdout ?? ""}\n--- stderr ---\n${r.stderr ?? ""}\nexit=${r.status}\n`;
	const log = join(opts.logs, `${label}.log`);
	writeFileSync(log, text);
	if (r.status === DISK_FLOOR_EXIT && text.includes("DISK_FLOOR"))
		throw new Error(`${label}: stopped at the 10 GiB disk floor`);
	if (r.status !== 0)
		throw new Error(`${label} exited ${r.status}; see ${label}.log`);
	if (opts.marker) {
		const m = opts.marker.exec(text);
		if (!m) throw new Error(`${label}: no ${opts.marker} line in its log`);
		return m[0];
	}
	return `exit=0`;
}
