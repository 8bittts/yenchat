// The disk floor of a long build: a watchdog that ends a step before the disk
// fills, and the free-space reading a script takes before it starts.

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
 * and the script exits 75. It signals until the group is empty, because a child
 * that starts during a signal misses it, and uses KILL after 5 s. Otherwise the
 * script exits with the command's status, as soon as the command does.
 * A HUP, INT or TERM to the script itself ends the group too, with KILL after
 * 2 s: Ctrl-C and a watchdog around this one reach only the script, and that
 * watchdog kills it after 5 s.
 */
export const DISK_WATCHDOG = `floor=$1; shift
flag=$(/usr/bin/mktemp -t disk-floor)
set -m
"$@" & pid=$!
set +m
stop() {
  for n in $(/usr/bin/seq 50); do
    signal=TERM; [ "$n" -gt "$1" ] && signal=KILL
    kill -s "$signal" -- -"$pid" 2>/dev/null || return 0
    /bin/sleep 0.2
  done
  echo "DISK_FLOOR group $pid still runs" >&2
}
watcher=
end() {
  trap '' HUP INT TERM
  [ -z "$watcher" ] || kill "$watcher" 2>/dev/null
  stop 10
  /bin/rm -f "$flag"
  exit "$1"
}
trap 'end 129' HUP
trap 'end 130' INT
trap 'end 143' TERM
(
  s=
  trap 'kill "$s" 2>/dev/null; exit 0' TERM
  while kill -0 "$pid" 2>/dev/null; do
    free=$(/bin/df -k . | /usr/bin/awk 'NR==2{print $4}')
    if [ "$free" -lt "$floor" ]; then
      echo "DISK_FLOOR free_kb=$free floor_kb=$floor" >&2
      echo stopped > "$flag"
      stop 25
      exit 0
    fi
    /bin/sleep 3 & s=$!
    wait "$s"
  done
) & watcher=$!
wait "$pid"; status=$?
[ -s "$flag" ] || kill "$watcher" 2>/dev/null
wait "$watcher" 2>/dev/null
if [ -s "$flag" ]; then /bin/rm -f "$flag"; exit ${DISK_FLOOR_EXIT}; fi
/bin/rm -f "$flag"
exit "$status"
`;
