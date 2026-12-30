import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A folder for the front of PATH whose `ps` lists the processes that name `dir`
 * and the ones below them where the real one lists the whole Mac. The kernel's
 * list of all processes can stand still for 10 s and more on a busy Mac. `ps`
 * reads that list for all processes and for more than one pid, but not for one
 * pid, and `pgrep` does not read it.
 */
export function ownPs(dir: string): string {
	const bin = join(dir, "own-ps");
	mkdirSync(bin);
	const named = dir.replace(/[.[\]*^$+?(){}|\\]/g, "\\$&");
	writeFileSync(
		join(bin, "ps"),
		`#!/bin/sh
case "$1" in -ax?*) ;; *) exec /bin/ps "$@" ;; esac
below() { for p in $(/usr/bin/pgrep -P "$1"); do echo "$p"; below "$p"; done; }
pids=$(for p in $(/usr/bin/pgrep -a -f '${named}'); do echo "$p"; below "$p"; done | sort -un)
option="-\${1#-ax}"; shift
for p in $pids; do /bin/ps "$option" "$@" -p "$p"; done
exit 0
`,
		{ mode: 0o700 },
	);
	return bin;
}
