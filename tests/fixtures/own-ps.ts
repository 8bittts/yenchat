import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A folder for the front of PATH whose `ps` lists the processes that name `dir`
 * and the ones below them where the real one lists the whole Mac. `ps` waits for
 * each process it lists, and a simulator that starts held it for 58 s; `pgrep`
 * does not wait.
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
pids=$(for p in $(/usr/bin/pgrep -a -f '${named}'); do echo "$p"; below "$p"; done | sort -un | tr '\\n' ,)
option="-\${1#-ax}"; shift
exec /bin/ps "$option" "$@" -p "$pids$$"
`,
		{ mode: 0o700 },
	);
	return bin;
}
