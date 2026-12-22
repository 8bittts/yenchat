import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	installShellIntegration,
	SHELL_ADDENDA,
	visibleText,
} from "./fixtures/engine-shell";
import {
	type Pane,
	scratch,
	underScript,
	zshrc,
} from "./fixtures/scripted-pane";

// A new pane with the engine's integration and YEN's addendum. It gets the
// engine's features (OSC 133 marks, OSC 7 with control characters removed, the
// title, the engine's prompt cursor) and YEN's (the `_yen_precmd` marker the
// sessions checks read, `y` and `browse`, YEN_VERSION), starts no `yen`,
// prints nothing, and keeps the user's own names.
//
// zsh starts as the engine starts it: ZDOTDIR is the bundle's zsh folder,
// YEN_ZSH_ZDOTDIR holds the user's, and the engine's .zshenv hands over to the
// addendum. bash starts in POSIX mode with ENV naming the bundle's yen.bash.
// The engine injects only a bash that is not Apple's /bin/bash. Apple's bash
// 3.2 does not read ENV in POSIX mode, so the test's first typed line does what
// bash does with ENV at startup: POSIX mode, then the ENV file. Bash 3.2 takes
// the engine's bash-preexec branch; a newer bash's PROMPT_COMMAND branch is a
// guest check.
//
// `y` and `browse` work whatever the user's shell defines: a function or an
// alias named rm, mktemp, trap or local is common (an rm that moves files to
// the Trash, for example), and `y` must neither call it nor bake it in when a
// startup file sources the integration with aliases on.

const ESC = "\x1b";
const BEL = "\x07";

interface Run extends Pane {
	/** Each call of the browse launcher, with its arguments. */
	browsed: string[];
}

/** A pane with the bundle's shell files and a browse launcher that records its arguments, picks `work/sub` for cd-on-quit, and fails with 3 for `fail`. */
function pane(
	run: (dir: string, env: NodeJS.ProcessEnv) => Pane,
	check: (p: Run) => void,
	bundle = "res",
) {
	const { dir, env } = scratch("yen-shell-pane-");
	try {
		installShellIntegration(join(dir, bundle, "shell-integration"));
		const path = join(dir, "res/bin/browse");
		writeFileSync(
			path,
			`#!/bin/bash
printf 'browse %s\\n' "$*" >> "$T_DIR/browse-calls"
[ "$1" = fail ] && exit 3
for a in "$@"; do case "$a" in --cwd-file=*) printf '%s' "$T_DIR/work/sub" > "\${a#--cwd-file=}" ;; esac; done
`,
		);
		chmodSync(path, 0o755);
		const p = run(dir, {
			...env,
			YEN_RESOURCES_DIR: join(dir, bundle),
			YEN_SHELL_FEATURES: "path,title",
		});
		const calls = join(dir, "browse-calls");
		check({
			...p,
			browsed: existsSync(calls)
				? readFileSync(calls, "utf8").trim().split("\n")
				: [],
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** `y here` gave the launcher a folder file and removed it. */
function expectFolderFileGone(call: string | undefined) {
	// macOS mktemp -t uses the user's temporary folder before TMPDIR.
	const file = /^browse here --cwd-file=(\S*yazi-cwd\.\S+)$/.exec(
		call ?? "",
	)?.[1];
	expect(file).toBeDefined();
	expect(existsSync(file ?? "")).toBe(false);
}

/** The engine's features on the terminal, and no message from the shell. */
function expectEngineFeatures(tty: string) {
	// OSC 133: prompt start, command start and command end.
	for (const mark of ["133;A", "133;C", "133;D"])
		expect(tty).toContain(`${ESC}]${mark}`);
	// OSC 7 for each cd, with the control character removed from the path.
	expect(tty).toMatch(
		new RegExp(`${ESC}\\]7;kitty-shell-cwd://[^${BEL}]*/work/ab${BEL}`),
	);
	// Only OSC 7 strips control characters in bash: it prints \w in the title
	// and \W in the prompt as they are, in the engine as in YEN 1.313.
	expect(tty).not.toMatch(
		new RegExp(`${ESC}\\]7;kitty-shell-cwd://[^${BEL}]*/work/a${BEL}`),
	);
	// The title and the engine's blinking bar at the prompt.
	expect(tty).toContain(`${ESC}]2;`);
	expect(tty).toContain(`${ESC}[5 q`);
	expect(visibleText(tty)).not.toMatch(
		/not found|no such file|error|warning|yen:|integration/i,
	);
}

/** Starts zsh with `rc` as the user's .zshrc; `lines` run at its prompts. */
const zsh =
	(
		rc: string,
		lines: string[],
		over: (dir: string) => Record<string, string> = () => ({}),
	) =>
	(dir: string, env: NodeJS.ProcessEnv) => {
		writeFileSync(join(dir, "z/.zshrc"), rc);
		writeFileSync(join(dir, "lines"), `${lines.join("\n")}\nexit\n`);
		return underScript(dir, { ...env, ...over(dir) }, "/bin/zsh -d -i");
	};
/** Starts bash with `rc` as the user's rc file; `lines` run at its prompts. */
const bash =
	(rc: string, lines: string[], over: Record<string, string> = {}) =>
	(dir: string, env: NodeJS.ProcessEnv) => {
		writeFileSync(join(dir, "bashrc"), rc);
		const shell = `/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`;
		return underScript(dir, { ...env, ...over }, shell, [...lines, "exit"]);
	};

/** A .zshrc that sources the integration itself, for a pane without the engine's launch. */
const sourcedZshrc = (before = "", after = "") =>
	zshrc(before, after).replace(
		/^source .*integration\.zsh"$/m,
		'source "$YEN_RESOURCES_DIR/shell-integration/zsh/yen-integration"',
	);
const SOURCE = 'source "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"\n';

describe("a new zsh pane", () => {
	test(
		"has the engine's and YEN's features and keeps the user's names",
		() =>
			pane(
				(dir, env) => {
					mkdirSync(join(dir, `work/a${BEL}b`));
					const rc = zshrc(
						[
							"mine() { print -r -- user.mine=ran >> $T_DIR/out; }",
							"alias la='print -r -- user.la=ran >> $T_DIR/out'",
						].join("\n"),
					).replace(/^source .*integration\.zsh"$/m, "");
					const lines = [
						'print -r -- "ver=$YEN_VERSION,$TERM_PROGRAM_VERSION" >> $T_DIR/out',
						'print -r -- "zdotdir=${ZDOTDIR#$T_DIR/}" >> $T_DIR/out',
						'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
						"mine",
						"la",
						"cd $T_DIR/work/a*b",
						"cd $T_DIR/work",
						"y here",
						'print -r -- "after_y=${PWD#$T_DIR/}" >> $T_DIR/out',
						"browse there",
					];
					return zsh(rc, lines, () => ({
						ZDOTDIR: join(dir, "res/shell-integration/zsh"),
						YEN_ZSH_ZDOTDIR: join(dir, "z"),
						YEN_SHELL_FEATURES: "cursor:blink,path,title",
						TERM_PROGRAM: "yen",
						TERM_PROGRAM_VERSION: "2.0.0",
					}))(dir, env);
				},
				(p) => {
					expect(p.status).toBe(0);
					expect(p.out).toEqual({
						ver: "2.000,2.000",
						zdotdir: "z",
						marker: "_yen_precmd",
						"user.mine": "ran",
						"user.la": "ran",
						after_y: "work/sub",
					});
					expectEngineFeatures(p.tty);
					expect(p.tty).not.toContain(`/work/a${BEL}b`);
					expect(p.calls).toEqual([]);
					expect(p.tmp).toEqual([]);
					expect(p.browsed).toHaveLength(2);
					expectFolderFileGone(p.browsed[0]);
					expect(p.browsed[1]).toBe("browse there");
				},
			),
		70_000,
	);

	test(
		"loads the same way from the user's .zshrc when automatic integration is off",
		() =>
			pane(
				zsh(sourcedZshrc(), [
					'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
					'print -r -- "y=$(( $+functions[y] ))" >> $T_DIR/out',
				]),
				(p) => {
					expect(p.out).toEqual({ marker: "_yen_precmd", y: "1" });
					expect(p.tty).toContain(`${ESC}]133;A`);
					expect(p.calls).toEqual([]);
				},
			),
		70_000,
	);
});

describe("a new bash pane", () => {
	test(
		"has the engine's and YEN's features and keeps the user's names",
		() =>
			pane(
				(dir, env) => {
					mkdirSync(join(dir, `work/a${BEL}b`));
					writeFileSync(
						join(dir, "bashrc"),
						[
							"browse() { echo user.browse=mine >> $T_DIR/out; }",
							"alias la='echo user.la=ran >> $T_DIR/out'",
							"",
						].join("\n"),
					);
					return underScript(
						dir,
						{
							...env,
							ENV: join(dir, "res/shell-integration/bash/yen.bash"),
							YEN_BASH_INJECT: "1",
							YEN_BASH_RCFILE: join(dir, "bashrc"),
							HISTFILE: join(dir, "home/.bash_history"),
							YEN_BASH_UNEXPORT_HISTFILE: "1",
							YEN_SHELL_FEATURES: "cursor:blink,path,title",
							TERM_PROGRAM: "yen",
							TERM_PROGRAM_VERSION: "1.0.313",
						},
						"/bin/bash --noprofile --norc -i",
						[
							'set -o posix; . "$ENV"',
							'echo "ver=$YEN_VERSION,$TERM_PROGRAM_VERSION" >> $T_DIR/out',
							'echo "posix=$(shopt -o -q posix && echo on || echo off)" >> $T_DIR/out',
							'echo "hooks=${precmd_functions[*]}" >> $T_DIR/out',
							"browse x",
							"la",
							"cd $T_DIR/work/a*b",
							"cd $T_DIR/work",
							"y here",
							'echo "after_y=${PWD#$T_DIR/}" >> $T_DIR/out',
							"exit",
						],
					);
				},
				(p) => {
					expect(p.status).toBe(0);
					expect(p.out).toEqual({
						ver: "1.313,1.313",
						posix: "off",
						hooks: expect.stringContaining("__yen_precmd"),
						"user.browse": "mine",
						"user.la": "ran",
						after_y: "work/sub",
					});
					expectEngineFeatures(p.tty);
					expect(p.calls).toEqual([]);
					expect(p.tmp).toEqual([]);
					expect(p.browsed).toHaveLength(1);
					expectFolderFileGone(p.browsed[0]);
				},
			),
		70_000,
	);

	test(
		"loads the same way from the user's .bashrc when automatic integration is off",
		() =>
			pane(
				bash(
					SOURCE,
					[
						'echo "ver=$YEN_VERSION" >> $T_DIR/out',
						'echo "hooks=${precmd_functions[*]}" >> $T_DIR/out',
						"browse there",
					],
					{ TERM_PROGRAM: "yen", TERM_PROGRAM_VERSION: "2.0.0" },
				),
				(p) => {
					expect(p.status).toBe(0);
					expect(p.out).toEqual({
						ver: "2.000",
						hooks: expect.stringContaining("__yen_precmd"),
					});
					expect(p.tty).toContain(`${ESC}]133;A`);
					expect(p.browsed).toEqual(["browse there"]);
					expect(p.calls).toEqual([]);
				},
			),
		70_000,
	);

	// The bundle's own layout, so `y` looks for the launcher beside the folder too.
	test(
		"y and browse answer under set -u when the pane variables are missing",
		() =>
			pane(
				bash(SOURCE, [
					"set -u",
					"unset YEN_BIN_DIR",
					"browse there; echo status=$? >> $T_DIR/out",
					"unset YEN_RESOURCES_DIR",
					"y; echo y_status=$? >> $T_DIR/out",
					"set +u; exit",
				]),
				(p) => {
					// The engine's own hook reads BASHPID, which bash 3.2 does not have.
					expect(p.tty).not.toMatch(/YEN_\w+: unbound variable/);
					expect(p.tty).toContain("y: YEN's browse was not found");
					expect(p.out).toEqual({ status: "0", y_status: "127" });
				},
				"res/yen",
			),
		70_000,
	);
});

describe("y under the user's own names", () => {
	const FUNCTIONS = ["rm", "mktemp"]
		.map(
			(n) =>
				`function ${n} { echo "user.${n}=called" >> $T_DIR/out; return 1; }`,
		)
		.join("\n");
	/** Aliases that end after the integration loads; one that `y` kept would still run. */
	const aliases = (names: string[]) => ({
		before: names
			.map((n) => `alias ${n}='echo user.${n}=called >> $T_DIR/out; true'`)
			.join("\n"),
		after: `unalias ${names.join(" ")}`,
	});
	const zshNames = aliases(["rm", "mktemp", "trap", "local", "setopt"]);
	// bash-preexec, which the engine loads, uses `local` and `trap` itself.
	const bashNames = aliases(["rm", "mktemp"]);
	const LINES = [
		"y here",
		'echo "after_y=${PWD#$T_DIR/}" >> $T_DIR/out',
		"y fail; echo y_status=$? >> $T_DIR/out",
	];

	for (const [what, run] of [
		["functions in zsh", zsh(sourcedZshrc(FUNCTIONS), LINES)],
		[
			"aliases on in a .zshrc",
			zsh(sourcedZshrc(zshNames.before, zshNames.after), LINES),
		],
		["functions in bash", bash(`${FUNCTIONS}\n${SOURCE}`, LINES)],
		[
			"aliases on in a .bashrc",
			bash(`${bashNames.before}\n${SOURCE}${bashNames.after}\n`, LINES),
		],
	] as const)
		test(
			`calls none of the user's ${what}, and returns the browser's status`,
			() =>
				pane(run, (p) => {
					expect(p.out).toEqual({ after_y: "work/sub", y_status: "3" });
					expectFolderFileGone(p.browsed[0]);
				}),
			70_000,
		);

	// No test sends a signal to a shell that waits in `y`, so this reads the source.
	test("removes the folder file on a signal too", () => {
		const read = (path: string) =>
			readFileSync(join(SHELL_ADDENDA, path), "utf8");
		const zshSource = read("zsh/yen-integration.zsh");
		expect(zshSource).toMatch(/trap '[^']*rm -f -- "\$tmp"' INT TERM HUP$/m);
		expect(zshSource).toContain("setopt localtraps");
		expect(read("bash/yen-integration.bash")).toMatch(
			/trap '[^']*rm -f -- "\$tmp"' EXIT INT TERM HUP$/m,
		);
	});
});
