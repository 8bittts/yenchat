// Process steps of a clean-root build: each runs under a disk guard with its
// whole output in a log, and passes only on exit 0 plus its positive marker.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

/** Other agents on this Mac need 10 GiB free at all times. */
export const DISK_FLOOR_KB = 10 * 1024 * 1024;

/** Exit status of the guard when it stopped a step at the disk floor. */
export const DISK_FLOOR_EXIT = 75;

/**
 * bash -c DISK_GUARD guard <floor KiB> <cmd> [args...]: runs the command in
 * its own process group while a watcher checks df every 5 s; below the floor
 * it ends that group, the only processes it started, and exits 75.
 */
export const DISK_GUARD = `floor=$1; shift
flag="$TMPDIR/disk-guard.$$"
set -m
"$@" & pid=$!
set +m
(
  while kill -0 "$pid" 2>/dev/null; do
    free=$(/bin/df -k . | /usr/bin/awk 'NR==2{print $4}')
    if [ "$free" -lt "$floor" ]; then
      echo "DISK_FLOOR free_kb=$free floor_kb=$floor" >&2
      echo stopped > "$flag"
      kill -TERM -"$pid" 2>/dev/null
      exit 0
    fi
    /bin/sleep 5
  done
) & watcher=$!
wait "$pid"; status=$?
kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
if [ -s "$flag" ]; then /bin/rm -f "$flag"; exit ${DISK_FLOOR_EXIT}; fi
/bin/rm -f "$flag"
exit "$status"
`;

export interface StepRecord {
	step: string;
	marker: string;
	/** Product path relative to the root, or null for a step with no single product. */
	product: string | null;
	sha256: string | null;
}

/** Free space under a path in KiB, from df. */
export function diskFreeKb(path: string): number {
	const r = spawnSync("/bin/df", ["-k", path], { encoding: "utf8" });
	const free = Number(r.stdout?.trim().split("\n").at(-1)?.split(/\s+/)[3]);
	if (r.status !== 0 || !Number.isFinite(free))
		throw new Error(`df gave no free space for ${path}`);
	return free;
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
		["-c", DISK_GUARD, "guard", String(DISK_FLOOR_KB), cmd, ...args],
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

export function fileSha(path: string): string {
	return sha256(readFileSync(path));
}
