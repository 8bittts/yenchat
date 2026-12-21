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
import { installShellIntegration, visibleText } from "./fixtures/engine-shell";
import { scratch, underScript } from "./fixtures/scripted-pane";

// A new bash pane as the engine starts one: bash in POSIX mode with ENV naming
// the bundle's yen.bash, which is YEN's addendum. The addendum defines `y` and
// `browse` and sources the engine's script beside it, which leaves POSIX mode,
// reads the user's startup files and loads the real bash-preexec. The pane
// gets the engine's features and YEN's, starts no `yen`, prints nothing, and
// the user's own function and alias of the same names win.
//
// The engine injects only a bash that is not Apple's /bin/bash. Apple's bash
// 3.2 does not read ENV in POSIX mode, so the first pane below starts it
// without startup files and its first typed line does what bash does with ENV
// at startup: POSIX mode, then the ENV file. Bash 3.2 takes the engine's
// bash-preexec branch; a newer bash's PROMPT_COMMAND branch is a guest check.

const ESC = "\x1b";
const BEL = "\x07";

function browseStub(dir: string) {
	const path = join(dir, "res/bin/browse");
	writeFileSync(
		path,
		`#!/bin/bash
printf 'browse %s\\n' "$*" >> "$T_DIR/browse-calls"
for a in "$@"; do case "$a" in --cwd-file=*) printf '%s' "$T_DIR/work/sub" > "\${a#--cwd-file=}" ;; esac; done
`,
	);
	chmodSync(path, 0o755);
}

describe("a new bash pane with the engine integration and YEN's addendum", () => {
	test("has the engine's and YEN's features and keeps the user's names", () => {
		const { dir, env } = scratch("yen-bash-addendum-");
		try {
			const shells = join(dir, "res/shell-integration");
			installShellIntegration(shells);
			browseStub(dir);
			mkdirSync(join(dir, `work/a${BEL}b`));
			writeFileSync(
				join(dir, "bashrc"),
				[
					"browse() { echo user.browse=mine >> $T_DIR/out; }",
					"alias la='echo user.la=ran >> $T_DIR/out'",
					"",
				].join("\n"),
			);
			const pane = underScript(
				dir,
				{
					...env,
					ENV: join(shells, "bash/yen.bash"),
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
					'echo "y=$(type -t y)" >> $T_DIR/out',
					"browse x",
					"la",
					"cd $T_DIR/work/a*b",
					"cd $T_DIR/work",
					"y here",
					'echo "after_y=$PWD" >> $T_DIR/out',
					"exit",
				],
			);
			expect(pane.status).toBe(0);
			expect(pane.out).toEqual({
				ver: "1.313,1.313",
				posix: "off",
				hooks: expect.stringContaining("__yen_precmd"),
				y: "function",
				"user.browse": "mine",
				"user.la": "ran",
				after_y: join(dir, "work/sub"),
			});
			for (const mark of ["133;A", "133;C", "133;D"])
				expect(pane.tty).toContain(`${ESC}]${mark}`);
			expect(pane.tty).toMatch(
				new RegExp(`${ESC}\\]7;kitty-shell-cwd://[^${BEL}]*/work/ab${BEL}`),
			);
			// Only OSC 7 strips control characters: bash prints \w in the title
			// and \W in the prompt as they are, in the engine as in YEN 1.313.
			expect(pane.tty).not.toMatch(
				new RegExp(`${ESC}\\]7;kitty-shell-cwd://[^${BEL}]*/work/a${BEL}`),
			);
			expect(pane.tty).toContain(`${ESC}]2;`);
			expect(pane.tty).toContain(`${ESC}[5 q`);
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
			const browsed = readFileSync(join(dir, "browse-calls"), "utf8")
				.trim()
				.split("\n");
			expect(browsed).toHaveLength(1);
			// macOS mktemp -t uses the user's temporary folder before TMPDIR.
			const cwdFile = /^browse here --cwd-file=(\S*yazi-cwd\.\S+)$/.exec(
				browsed[0] ?? "",
			)?.[1];
			expect(cwdFile).toBeDefined();
			expect(existsSync(cwdFile ?? "")).toBe(false);
			expect(visibleText(pane.tty)).not.toMatch(
				/not found|no such file|error|warning|yen:|integration/i,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);

	test("loads the same way from the user's .bashrc when automatic integration is off", () => {
		const { dir, env } = scratch("yen-bash-addendum-");
		try {
			installShellIntegration(join(dir, "res/shell-integration"));
			browseStub(dir);
			writeFileSync(
				join(dir, "bashrc"),
				'source "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"\n',
			);
			const pane = underScript(
				dir,
				{ ...env, TERM_PROGRAM: "yen", TERM_PROGRAM_VERSION: "2.0.0" },
				`/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`,
				[
					'echo "ver=$YEN_VERSION" >> $T_DIR/out',
					'echo "hooks=${precmd_functions[*]}" >> $T_DIR/out',
					"browse there",
					"exit",
				],
			);
			expect(pane.status).toBe(0);
			expect(pane.out).toEqual({
				ver: "2.000",
				hooks: expect.stringContaining("__yen_precmd"),
			});
			expect(pane.tty).toContain(`${ESC}]133;A`);
			expect(readFileSync(join(dir, "browse-calls"), "utf8")).toBe(
				"browse there\n",
			);
			expect(pane.calls).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
