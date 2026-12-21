import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/** The shared shell-integration file list and checks of the bundle phase and the release gate. */
export const SHELL_FILES_LIB = join(
	ROOT,
	"scripts/lib/shell-integration-files.sh",
);

/** YEN's addenda, as the repository holds them. */
export const SHELL_ADDENDA = join(
	ROOT,
	"yen-terminal/customizations/shell-integration",
);

/**
 * The engine's zsh and bash files at the pin, byte for byte as the engine
 * build emits them; `yen-app/engine-share.json` declares their digests.
 */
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

/**
 * Writes the shell integration a bundle ships, from the pinned engine files
 * and the repository's addenda, into `dest` (the bundle's
 * `Resources/yen/shell-integration`).
 */
export function installShellIntegration(dest: string): void {
	const r = withShellLib('install_shell_integration "$1" "$2" "$3"', [
		ENGINE_SHELL_FIXTURE,
		SHELL_ADDENDA,
		dest,
	]);
	if (r.status !== 0)
		throw new Error(`install_shell_integration failed: ${r.stdout}${r.stderr}`);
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
