// Whether a verify copy's own `yen web` CLI names the copy as its target,
// read without posting anything. A CLI that cannot name the copy posts a
// command with no target, and every running YEN acts on that (1.313 knows
// no YENVerify.app), so such a copy is refused while another YEN runs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const RESOLVER_FUNCTIONS = [
	"trim_whitespace",
	"canonical_executable_path",
	"resource_root",
	"resolve_target_executable_path",
] as const;

/** The named top-level shell functions of a script, each from `name() {` to its closing `}`. */
export function extractShellFunctions(
	text: string,
	names: readonly string[],
): string {
	const lines = text.split("\n");
	return names
		.map((name) => {
			const start = lines.indexOf(`${name}() {`);
			if (start < 0) throw new Error(`the CLI has no function ${name}`);
			const end = lines.indexOf("}", start + 1);
			if (end < 0) throw new Error(`function ${name} does not close`);
			return lines.slice(start, end + 1).join("\n");
		})
		.join("\n");
}

/** The CLI library, beside `commands/`, that holds the shared resolver functions. */
export const CLI_LIB = "lib/common.sh";

/** The text of `CLI_LIB` under a CLI root (`yen-cli` or `Contents/Resources`); "" when absent. */
export function readCliLib(cliRoot: string): string {
	const path = join(cliRoot, CLI_LIB);
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/**
 * The target the CLI would post from a copy whose resources are `resourcesDir`,
 * with no override in the environment; "" when it names none. `libText` is
 * the CLI's `CLI_LIB`, where the current CLI keeps the functions it shares
 * with `yen reload`; an older CLI keeps them all in the web command.
 */
export function staticWebTarget(
	cliText: string,
	resourcesDir: string,
	libText = "",
): string {
	const script = `${libText}\n${extractShellFunctions(`${libText}\n${cliText}`, RESOLVER_FUNCTIONS)}\nresolve_target_executable_path`;
	const result = spawnSync(
		"/bin/bash",
		["--noprofile", "--norc", "-c", script],
		{
			env: {
				NODE_ENV: "production",
				PATH: "/usr/bin:/bin",
				YEN_RESOURCES: resourcesDir,
			},
			encoding: "utf8",
			timeout: 10000,
		},
	);
	return result.status === 0 ? result.stdout.trim() : "";
}

/** A YEN app process, told by its executable path. */
export function isYenExecutable(path: string): boolean {
	// By the executable only, so a renamed or duplicated install counts too.
	return (
		path.endsWith("/Contents/MacOS/yen") ||
		path.endsWith("/YEN") ||
		path.endsWith("/yenverify")
	);
}

/** The refusal text when the copy's CLI would not target the copy while another YEN runs. */
export function untargetedRefusal(
	target: string,
	copyExecutable: string,
	otherYenProcesses: number,
): string | null {
	if (target === copyExecutable || otherYenProcesses === 0) return null;
	return `UNTARGETED-REFUSAL: the copy's yen web CLI would target ${target || "nothing"}, not the copy, while ${otherYenProcesses} other YEN process(es) run; nothing launched`;
}

/** Web commands that change state; each needs a status that names the copy first. */
const STATE_VERBS = new Set(["open", "close", "reload", "back", "forward"]);

/** Whether a `yen` argument list is a web command that changes state. */
export function changesWebState(args: string[]): boolean {
	return args[0] === "web" && STATE_VERBS.has(args[1] ?? "");
}

/** Why a state-changing web command is refused: the status must name the copy. */
export function copyAcknowledgedRefusal(
	acknowledged: string,
	copyExecutable: string,
): string | null {
	if (copyExecutable !== "" && acknowledged === copyExecutable) return null;
	return `WEB-GATE: web status named ${acknowledged ? "another executable" : "no executable"}, not the copy; no web command sent`;
}

/**
 * The fixture shell's gate passes from its `web-gate.txt`; a `gate=failed`
 * line fails the run, because the shell then sent no further web command.
 */
export function shellWebGatePasses(text: string): number {
	const lines = text.split("\n").filter(Boolean);
	if (lines.some((line) => line.startsWith("gate=failed")))
		throw new Error(
			"WEB-GATE: the fixture shell's web status did not name the copy; it sent no further web command",
		);
	return lines.length;
}
