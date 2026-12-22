// The disk floor of a long build: a watchdog that ends a step before the disk
// fills, and the free-space reading a script takes before it starts.

import { spawnSync } from "node:child_process";
import { run } from "./host";

/** Free space under a path in KiB, from df. */
export function diskFreeKb(path: string): number {
	const line = run("/bin/df", ["-k", path]).stdout.trim().split("\n").at(-1);
	const free = Number(line?.split(/\s+/)[3]);
	if (!Number.isFinite(free))
		throw new Error(`df gave no free space for ${path}`);
	return free;
}

/** The floor other agents on this Mac need: 10 GiB free at all times. */
export const DISK_FLOOR_KB = 10 * 1024 * 1024;

/** Exit status of the watchdog when it stopped a step at the disk floor. */
export const DISK_FLOOR_EXIT = 75;

/**
 * bash -c DISK_WATCHDOG watchdog <floor KiB> <cmd> [args...]: runs the command
 * in its own process group while a background watcher checks df every 3 s.
 * Below the floor the watcher ends that group, the only processes it started,
 * and the script exits 75. Otherwise it exits with the command's status, as
 * soon as the command does.
 */
export const DISK_WATCHDOG = `floor=$1; shift
flag=$(/usr/bin/mktemp -t disk-floor)
set -m
"$@" & pid=$!
set +m
(
  s=
  trap 'kill "$s" 2>/dev/null; exit 0' TERM
  while kill -0 "$pid" 2>/dev/null; do
    free=$(/bin/df -k . | /usr/bin/awk 'NR==2{print $4}')
    if [ "$free" -lt "$floor" ]; then
      echo "DISK_FLOOR free_kb=$free floor_kb=$floor" >&2
      echo stopped > "$flag"
      kill -TERM -"$pid" 2>/dev/null
      exit 0
    fi
    /bin/sleep 3 & s=$!
    wait "$s"
  done
) & watcher=$!
wait "$pid"; status=$?
kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
if [ -s "$flag" ]; then /bin/rm -f "$flag"; exit ${DISK_FLOOR_EXIT}; fi
/bin/rm -f "$flag"
exit "$status"
`;

export function mustSpawn(
	cmd: string,
	args: string[],
	opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(cmd, args, {
		cwd: opts.cwd,
		env: opts.env,
		encoding: "utf8",
		maxBuffer: 512 * 1024 * 1024,
	});
	if (result.error) throw result.error;
	return {
		status: result.status,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}
