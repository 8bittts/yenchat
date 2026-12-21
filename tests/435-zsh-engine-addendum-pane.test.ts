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
import { scratch, underScript, zshrc } from "./fixtures/scripted-pane";

// A new zsh pane as the engine starts it: ZDOTDIR is the bundle's zsh folder,
// YEN_ZSH_ZDOTDIR holds the user's, and the engine's .zshenv hands over to
// YEN's addendum, which loads the engine's integration. The pane gets the
// engine's features (OSC 133 marks, OSC 7 with control characters removed,
// the title, the engine's prompt cursor) and YEN's (the `_yen_precmd`
// marker the sessions checks read, `y` and `browse`, YEN_VERSION). It starts
// no `yen` at startup or on `cd`, prints nothing, and keeps the user's own
// functions, aliases and ZDOTDIR.

const ESC = "\x1b";
const BEL = "\x07";
const NO_FORK = "(version 1)(allow default)(deny process-fork)";

/** A browse launcher that records its arguments and picks `work/sub` for cd-on-quit. */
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

/** The pane environment of the engine's zsh launch with the bundle at `res`. */
function enginePane(dir: string, env: NodeJS.ProcessEnv) {
	const zsh = join(dir, "res/shell-integration/zsh");
	return {
		...env,
		ZDOTDIR: zsh,
		YEN_ZSH_ZDOTDIR: join(dir, "z"),
		YEN_SHELL_FEATURES: "cursor:blink,path,title",
		TERM_PROGRAM: "yen",
		TERM_PROGRAM_VERSION: "2.0.0",
	};
}

/** The user's .zshrc: their own function and alias, then the line feeder, without loading the integration again. */
const userZshrc = () =>
	zshrc(
		[
			"mine() { print -r -- user.mine=ran >> $T_DIR/out; }",
			"alias la='print -r -- user.la=ran >> $T_DIR/out'",
		].join("\n"),
	).replace(/^source .*integration\.zsh"$/m, "");

describe("a new zsh pane with the engine integration and YEN's addendum", () => {
	test("has the engine's and YEN's features and keeps the user's names", () => {
		const { dir, env } = scratch("yen-zsh-addendum-");
		try {
			installShellIntegration(join(dir, "res/shell-integration"));
			browseStub(dir);
			mkdirSync(join(dir, `work/a${BEL}b`));
			writeFileSync(join(dir, "z/.zshrc"), userZshrc());
			const lines = [
				'print -r -- "ver=$YEN_VERSION,$TERM_PROGRAM_VERSION" >> $T_DIR/out',
				'print -r -- "zdotdir=$ZDOTDIR" >> $T_DIR/out',
				'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
				'print -r -- "kinds=$(( $+functions[y] )),$(( $+functions[browse] ))" >> $T_DIR/out',
				"mine",
				"la",
				"cd $T_DIR/work/a*b",
				"cd $T_DIR/work",
				"y here",
				'print -r -- "after_y=$PWD" >> $T_DIR/out',
				"browse there",
				"exit",
			];
			writeFileSync(join(dir, "lines"), `${lines.join("\n")}\n`);
			const pane = underScript(dir, enginePane(dir, env), "/bin/zsh -d -i");
			expect(pane.status).toBe(0);
			expect(pane.out).toEqual({
				ver: "2.000,2.000",
				zdotdir: join(dir, "z"),
				marker: "_yen_precmd",
				kinds: "1,1",
				"user.mine": "ran",
				"user.la": "ran",
				after_y: join(dir, "work/sub"),
			});
			// OSC 133: prompt start, command start and command end.
			for (const mark of ["133;A", "133;C", "133;D"])
				expect(pane.tty).toContain(`${ESC}]${mark}`);
			// OSC 7 for each cd, with the control character removed from the path.
			expect(pane.tty).toMatch(
				new RegExp(`${ESC}\\]7;kitty-shell-cwd://[^${BEL}]*/work/ab${BEL}`),
			);
			expect(pane.tty).not.toContain(`/work/a${BEL}b`);
			// The title and the engine's blinking bar at the prompt.
			expect(pane.tty).toContain(`${ESC}]2;`);
			expect(pane.tty).toContain(`${ESC}[5 q`);
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
			const browsed = readFileSync(join(dir, "browse-calls"), "utf8")
				.trim()
				.split("\n");
			expect(browsed).toHaveLength(2);
			// macOS mktemp -t uses the user's temporary folder before TMPDIR.
			const cwdFile = /^browse here --cwd-file=(\S*yazi-cwd\.\S+)$/.exec(
				browsed[0] ?? "",
			)?.[1];
			expect(cwdFile).toBeDefined();
			expect(existsSync(cwdFile ?? "")).toBe(false);
			expect(browsed[1]).toBe("browse there");
			expect(visibleText(pane.tty)).not.toMatch(
				/not found|no such file|error|warning|yen:|integration/i,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);

	test("starts no program at startup or on cd", () => {
		const { dir, env } = scratch("yen-zsh-addendum-");
		try {
			installShellIntegration(join(dir, "res/shell-integration"));
			writeFileSync(join(dir, "z/.zshrc"), userZshrc());
			writeFileSync(
				join(dir, "lines"),
				[
					"cd $T_DIR/work/sub",
					'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
					'print -r -- "ver=$YEN_VERSION" >> $T_DIR/out',
					"exit",
					"",
				].join("\n"),
			);
			const pane = underScript(
				dir,
				enginePane(dir, env),
				`/usr/bin/sandbox-exec -p '${NO_FORK}' /bin/zsh -d -i`,
			);
			expect(pane.out).toEqual({ marker: "_yen_precmd", ver: "2.000" });
			expect(pane.tty).not.toContain("fork failed");
			expect(pane.calls).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);

	test("loads the same way from the user's .zshrc when automatic integration is off", () => {
		const { dir, env } = scratch("yen-zsh-addendum-");
		try {
			installShellIntegration(join(dir, "res/shell-integration"));
			writeFileSync(
				join(dir, "z/.zshrc"),
				zshrc().replace(
					/^source .*integration\.zsh"$/m,
					'source "$YEN_RESOURCES_DIR/shell-integration/zsh/yen-integration"',
				),
			);
			writeFileSync(
				join(dir, "lines"),
				[
					'print -r -- "marker=${precmd_functions[(r)_yen_precmd]}" >> $T_DIR/out',
					'print -r -- "y=$(( $+functions[y] ))" >> $T_DIR/out',
					"exit",
					"",
				].join("\n"),
			);
			const pane = underScript(
				dir,
				{ ...env, TERM_PROGRAM: "yen", TERM_PROGRAM_VERSION: "1.0.313" },
				"/bin/zsh -d -i",
			);
			expect(pane.out).toEqual({ marker: "_yen_precmd", y: "1" });
			expect(pane.tty).toContain(`${ESC}]133;A`);
			expect(pane.calls).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
