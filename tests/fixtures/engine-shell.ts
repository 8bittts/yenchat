import { spawnSync } from "node:child_process";
import { cpSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/** The addenda and checks that the bundle phase and the release gate share. */
export const SHELL_FILES_LIB = join(
	ROOT,
	"scripts/lib/shell-integration-files.sh",
);

/** YEN's addenda, as the repository holds them. */
export const SHELL_ADDENDA = join(
	ROOT,
	"yen-terminal/customizations/shell-integration",
);

/** The zsh and bash files of `yen-app/share`, whose digests `yen-app/share.json` holds. */
export const ENGINE_SHELL_FIXTURE = join(
	import.meta.dir,
	"engine-shell-integration",
);

/** Runs a bash script with the shared library sourced; `$1`.. are `args`. */
export function withShellLib(script: string, args: string[] = []) {
	return spawnSync(
		"/bin/bash",
		["-c", `source "${SHELL_FILES_LIB}"; ${script}`, "t", ...args],
		{
			encoding: "utf8",
			env: { HOME: "/nonexistent", NODE_ENV: "test", PATH: "/usr/bin:/bin" },
		},
	);
}

/** Writes the shell integration a bundle ships into `dest` (`Resources/yen/shell-integration`). */
export function installShellIntegration(dest: string): void {
	cpSync(ENGINE_SHELL_FIXTURE, dest, { recursive: true });
	const r = withShellLib('install_shell_addenda "$1" "$2"', [
		SHELL_ADDENDA,
		dest,
	]);
	if (r.status !== 0)
		throw new Error(`install_shell_addenda failed: ${r.stdout}${r.stderr}`);
}

const ESC = "\x1b";
const BEL = "\x07";

/** The end of the escape sequence that starts at `i` (an ESC), exclusive. */
function sequenceEnd(tty: string, i: number): number {
	const kind = tty[i + 1];
	let j = i + 2;
	if (kind === "]") {
		while (
			j < tty.length &&
			tty[j] !== BEL &&
			tty.slice(j, j + 2) !== `${ESC}\\`
		)
			j++;
		return tty[j] === BEL ? j + 1 : j + 2;
	}
	if (kind === "[") {
		while (j < tty.length && !/[@-~]/.test(tty[j] ?? "")) j++;
		return j + 1;
	}
	return i + 2;
}

/** A terminal transcript without its OSC and CSI sequences: what a user reads. */
export function visibleText(tty: string): string {
	let out = "";
	let i = 0;
	while (i < tty.length) {
		if (tty[i] === ESC) {
			i = sequenceEnd(tty, i);
		} else {
			out += tty[i];
			i++;
		}
	}
	return out;
}
