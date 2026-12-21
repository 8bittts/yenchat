import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliBundle, plain } from "./fixtures/cli-bundle";

// A shell that an always-on session kept alive across the update to 2.000
// still holds the 1.313 wrapper functions in memory. They call the CLI of the
// updated bundle, `$YEN_BIN_DIR/yen <name>`, and the file browser launcher in
// `Resources/bin`. 2.000 is a reset, so the only promise is that such a shell
// does not hang or run something else: a wrapper of a removed tool reaches an
// unknown command, says so once and ends with status 1, and no program of that
// name starts; the 1.313 IDE hooks evaluate nothing and print nothing; the
// wrappers of the file browser keep working.

const BEL = String.fromCharCode(7);
/** An operating-system command, such as the title or current-folder report. */
const OSC = new RegExp(`${String.fromCharCode(27)}\\][^${BEL}]*${BEL}`, "g");
const V1313 = "44849a16b55adeb85fdf7ef3fd8802f7babf747f";
const SOURCES = {
	bash: "yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
	zsh: "yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
} as const;
const OPTIONS = {
	bash: ["--norc", "--noprofile", "-ic"],
	zsh: ["-f", "-ic"],
} as const;

const unknown = (name: string) =>
	`\nUnknown command: ${name}\n\nRun yen help to see available commands.\n\n`;
const COMPANION_TAIL =
	": retired YEN companion command; use the dedicated app or current workflow instead";

/** Each 1.313 wrapper of a removed tool and the subcommand it calls. */
const REMOVED: [string, string][] = [
	["btop", "btop"],
	["monitor", "monitor"],
	["resources", "resources"],
	["fastfetch", "fastfetch"],
	["fetch", "fetch"],
	["fast", "fast"],
	["bios", "bios"],
	["lazygit", "lazygit"],
	["gitlazy", "gitlazy"],
	["yengit", "yengit"],
	["gityen", "gityen"],
	["yenide", "ide"],
	["yenwhy", "ide"],
	["eval '??'", "ide"],
];
/** The 1.313 companion stubs, which live in the kept shell's own memory. */
const COMPANIONS = ["chat", "mail", "email", "calendar"];

const source1313 = (shell: keyof typeof SOURCES) => {
	const r = spawnSync("git", ["show", `${V1313}:${SOURCES[shell]}`], {
		cwd: join(import.meta.dir, ".."),
		encoding: "utf8",
	});
	expect(r.status, r.stderr).toBe(0);
	return r.stdout;
};

let app: CliBundle;
beforeEach(() => {
	app = new CliBundle();
});
afterEach(() => app.remove());

function keptShell(shell: keyof typeof SOURCES, lines: string[]) {
	const file = join(app.root, "shell/integration");
	mkdirSync(join(app.root, "shell"), { recursive: true });
	writeFileSync(file, source1313(shell));
	// bash 3.2 sources bash-preexec beside the integration; the stand-in sets
	// only the hook arrays, so the test needs no engine tree.
	writeFileSync(
		join(app.root, "shell/bash-preexec.sh"),
		"precmd_functions=()\npreexec_functions=()\n",
	);
	return spawnSync(
		`/bin/${shell}`,
		[...OPTIONS[shell], [`source ${file} >/dev/null`, ...lines].join("\n")],
		{
			cwd: app.home,
			encoding: "utf8",
			env: {
				HOME: app.home,
				NODE_ENV: "test",
				PATH: `${app.path}:/usr/bin:/bin`,
				TERM: "xterm",
				TMPDIR: app.root,
				YEN_BIN_DIR: join(app.resources, "bin"),
				YEN_RESOURCES_DIR: join(app.resources, "yen"),
				YEN_WELCOME_SHOWN: "1",
			},
			input: "",
			killSignal: "SIGKILL",
			timeout: 20_000,
		},
	);
}

/** A shell's standard error without bash's notice that it has no terminal. */
const said = (stderr: string) =>
	stderr
		.split("\n")
		.filter((l) => l !== "" && l !== "bash: no job control in this shell");

for (const shell of ["zsh", "bash"] as const)
	describe(`a kept 1.313 ${shell}`, () => {
		test("ends each removed tool's wrapper as an unknown command and runs nothing else", () => {
			for (const [call] of REMOVED)
				if (!call.startsWith("eval")) app.onPath(call);
			const r = keptShell(
				shell,
				REMOVED.map(([call]) => `${call} --version; echo "${call}=$?"`),
			);
			expect(r.error).toBeUndefined();
			expect(r.status).toBe(0);
			expect(plain(r.stdout)).toBe(
				REMOVED.map(([call, sub]) => `${unknown(sub)}${call}=1\n`).join(""),
			);
			expect(said(r.stderr)).toEqual([]);
			expect(app.calls()).toEqual([]);
		}, 60_000);

		test("keeps its own companion stubs, which start nothing", () => {
			for (const name of COMPANIONS) app.onPath(name);
			const r = keptShell(
				shell,
				COMPANIONS.map((name) => `${name}; echo "${name}=$?"`),
			);
			expect(r.stdout.trim().split("\n")).toEqual(
				COMPANIONS.map((name) => `${name}=127`),
			);
			expect(said(r.stderr)).toEqual(
				COMPANIONS.map((name) => `${name}${COMPANION_TAIL}`),
			);
			expect(app.calls()).toEqual([]);
		}, 60_000);

		test("evaluates nothing from the IDE detect hook and prints nothing", () => {
			const start =
				shell === "zsh"
					? ["_yen_deferred_init >/dev/null", "_yen_ide_start_detect"]
					: ["__yen_ide_start_detect"];
			const apply =
				shell === "zsh" ? "_yen_ide_apply_detect" : "__yen_ide_apply_detect";
			const r = keptShell(shell, [
				...start,
				"sleep 2",
				apply,
				'echo "root=${YEN_PROJECT_ROOT-unset}"',
				`echo "left=$(ls "$TMPDIR" | grep -c yen-ide-detect)"`,
			]);
			expect(r.error).toBeUndefined();
			expect(plain(r.stdout).replace(OSC, "")).toBe("root=unset\nleft=0\n");
			// 1.313's bash prints the job number of the background detect when
			// job control is off, as it is without a terminal; 2.000 adds nothing.
			expect(said(r.stderr).filter((l) => !/^\[1\] \d+$/.test(l))).toEqual([]);
		}, 60_000);

		test("still opens the file browser through browse, files, fm and y", () => {
			app.bundled("browse");
			const r = keptShell(shell, [
				"browse a; echo browse=$?",
				"files b; echo files=$?",
				"fm c; echo fm=$?",
				"y d; echo y=$?",
			]);
			expect(r.error).toBeUndefined();
			expect(r.stdout.trim().split("\n")).toEqual([
				"browse=0",
				"files=0",
				"fm=0",
				"y=0",
			]);
			const calls = app.calls();
			expect(calls.map((c) => c[0])).toEqual([
				"bundled browse",
				"bundled browse",
				"bundled browse",
				"bundled browse",
			]);
			expect(calls.map((c) => c[1])).toEqual(["a", "b", "c", "d"]);
		}, 60_000);
	});
