import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	installShellIntegration,
	SHELL_ADDENDA,
} from "./fixtures/engine-shell";
import {
	type Pane,
	scratch,
	underScript,
	zshrc,
} from "./fixtures/scripted-pane";

// What a new pane's shell gets from the integration, and what it does not: no
// background process at startup or on `cd`, no name for the user but `y` and
// `browse`, no YEN variable but the version, and no change to the user's
// exit trap. The shells are interactive under script(1), so each typed line
// runs at a real prompt with the real hooks; the home, the temporary folder
// and the CLI are the test's own, and the `yen` in the resource folder records
// every call. With fork(2) denied, any process the integration starts shows as
// an error on the terminal.

const NO_FORK = "(version 1)(allow default)(deny process-fork)";

function pane(run: (dir: string, env: NodeJS.ProcessEnv) => Pane): Pane {
	const { dir, env } = scratch("yen-shell-start-");
	try {
		installShellIntegration(join(dir, "res/shell-integration"));
		return run(dir, {
			...env,
			TERM_PROGRAM: "yen",
			TERM_PROGRAM_VERSION: "2.0.0",
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** A zsh whose .zshrc is `rc` and that runs `lines` at its prompts. */
const zsh = (
	rc: string,
	lines: string[],
	over: (dir: string) => Record<string, string> = () => ({}),
	command = "/bin/zsh -d -i",
) =>
	pane((dir, env) => {
		writeFileSync(join(dir, "z/.zshrc"), rc);
		writeFileSync(join(dir, "lines"), `${lines.join("\n")}\nexit\n`);
		return underScript(dir, { ...env, ...over(dir) }, command);
	});

/** The user's .zshrc sources the integration itself, after `before`. */
const sourcing = (before = "") =>
	zshrc(before).replace(
		/^source .*integration\.zsh"$/m,
		'source "$YEN_RESOURCES_DIR/shell-integration/zsh/yen-integration"',
	);
/** The user's .zshrc leaves the integration to the engine's .zshenv. */
const plainZshrc = zshrc().replace(/^source .*integration\.zsh"$/m, "");
/** The environment of the engine's zsh launch: ZDOTDIR is the bundle's folder. */
const engineLaunch = (dir: string) => ({
	ZDOTDIR: join(dir, "res/shell-integration/zsh"),
	YEN_ZSH_ZDOTDIR: join(dir, "z"),
	YEN_SHELL_FEATURES: "cursor:blink,path,title",
});
/** The system rc files fork (macOS /etc/zshrc), so -d leaves them out. */
const ZSH_NO_FORK = `/usr/bin/sandbox-exec -p '${NO_FORK}' /bin/zsh -d -i`;

describe("an interactive zsh with the integration", () => {
	test("starts no yen at startup or on cd, leaves no other variable and no exit hook", () => {
		const added = (key: string, table: string, only = "[^_]*") => [
			`_t_new=(\${(k)${table}}); _t_new=(\${_t_new:|_t_${table}}); _t_new=(\${(M)_t_new:#${only}})`,
			`print -r -- "${key}=\${(j:,:)\${(@o)_t_new}}" >> $T_DIR/out`,
		];
		const p = zsh(
			sourcing(
				["functions", "aliases", "parameters"]
					.map((t) => `_t_${t}=(\${(k)${t}})`)
					.join("\n"),
			),
			[
				"cd $T_DIR/work/sub",
				...added("functions", "functions"),
				...added("aliases", "aliases"),
				...added("variables", "parameters", "YEN*"),
				'print -r -- "zshexit=${(j:,:)zshexit_functions}" >> $T_DIR/out',
			],
		);
		expect(p.status).toBe(0);
		expect(p.out).toEqual({
			// zsh's own is-at-least is autoloaded by the engine's version check.
			functions: "browse,is-at-least,y",
			aliases: "",
			variables: "YEN_VERSION",
			zshexit: "",
		});
		expect(p.calls).toEqual([]);
		expect(p.tmp).toEqual([]);
	}, 70_000);

	test("forks no process at startup, at a prompt or on cd", () => {
		const p = zsh(
			plainZshrc,
			[
				"cd $T_DIR/work/sub",
				'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
				'print -r -- "ver=$YEN_VERSION" >> $T_DIR/out',
				"cd $T_DIR",
			],
			engineLaunch,
			ZSH_NO_FORK,
		);
		expect(p.out).toEqual({ marker: "_yen_precmd", ver: "2.000" });
		expect(p.tty).not.toContain("fork failed");
		expect(p.calls).toEqual([]);
		expect(p.status).toBe(0);
	}, 70_000);

	test("the same run reports a fork that a typed line makes", () => {
		const p = zsh(
			plainZshrc,
			[
				'print -r -- "made=$(print x)" >> $T_DIR/out',
				"print -r -- marker=reached >> $T_DIR/out",
			],
			engineLaunch,
			ZSH_NO_FORK,
		);
		expect(p.out.marker).toBe("reached");
		expect(p.tty).toContain("fork failed");
	}, 70_000);
});

describe("an interactive bash with the integration", () => {
	/** A bash whose rc file is `rc` and that runs `lines`; `sandboxed` denies it fork(2). */
	const bash = (
		rc: string,
		lines: string[],
		sandboxed = false,
		exit = "exit",
	) =>
		pane((dir, env) => {
			writeFileSync(join(dir, "bashrc"), rc);
			const shell = `/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`;
			return underScript(
				dir,
				env,
				sandboxed ? `/usr/bin/sandbox-exec -p '${NO_FORK}' ${shell}` : shell,
				[...lines, exit],
			);
		});

	test("starts no yen at startup or on cd, leaves no other variable and keeps the user's EXIT trap", () => {
		const lists = [
			["functions", "compgen -A function"],
			["aliases", "compgen -a"],
			["variables", "compgen -v YEN"],
		] as const;
		const p = bash(
			[
				"trap 'echo last=user-exit >> \"$T_DIR/out\"' EXIT",
				...lists.map(([key, list]) => `_t_${key}="$(${list})"`),
				'source "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"',
				"",
			].join("\n"),
			[
				"cd $T_DIR/work/sub",
				...lists.map(
					([key, list]) =>
						`echo "${key}=$(comm -13 <(echo "$_t_${key}" | sort) <(${list} | sort) | grep -v '^_' | tr '\\n' ,)" >> $T_DIR/out`,
				),
				`echo "exittrap=$(trap -p EXIT)" >> $T_DIR/out`,
			],
			false,
			"exit 7",
		);
		expect(p.status).toBe(7);
		expect(p.out).toEqual({
			functions: "browse,y,",
			aliases: "",
			variables: "YEN_VERSION,",
			exittrap: `trap -- 'echo last=user-exit >> "$T_DIR/out"' EXIT`,
			last: "user-exit",
		});
		expect(p.calls).toEqual([]);
		expect(p.tmp).toEqual([]);
	}, 70_000);

	// The engine's own bash file runs `dirname` once at startup under macOS's bash.
	test("YEN's part forks no process at startup, at a prompt or on cd in bash", () => {
		const p = bash(
			`source "${join(SHELL_ADDENDA, "bash/yen-integration.bash")}"\n`,
			[
				"cd $T_DIR/work/sub",
				"echo marker=reached >> $T_DIR/out",
				"declare -F y browse > /dev/null && echo loaded=yes >> $T_DIR/out",
				"cd $T_DIR",
			],
			true,
		);
		expect(p.out).toEqual({ loaded: "yes", marker: "reached" });
		expect(p.tty).not.toContain("fork:");
	}, 70_000);

	test("the same bash run reports a fork that a typed line makes", () => {
		const p = bash("", ['echo "made=$(echo x)" >> $T_DIR/out'], true);
		expect(p.tty).toContain("fork:");
	}, 70_000);
});
