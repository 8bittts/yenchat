import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { installShellIntegration } from "./fixtures/engine-shell";
import { scratch, underScript, zshrc } from "./fixtures/scripted-pane";

// `y` and `browse` work whatever the user's own shell defines: a function or
// an alias named rm, mktemp, trap or local is common (an rm that moves files
// to the Trash, for example), and `y` must neither call it nor bake it in when
// a startup file sources the integration with aliases on. A missing pane
// variable under the user's `set -u` is an answer, not a shell error.

/** A pane with the bundle's layout and a browse launcher that records its arguments and picks `work/sub`. */
function pane() {
	const { dir, env } = scratch("yen-addendum-names-");
	installShellIntegration(join(dir, "res/yen/shell-integration"));
	const path = join(dir, "res/bin/browse");
	writeFileSync(
		path,
		`#!/bin/bash
printf 'browse %s\\n' "$*" >> "$T_DIR/browse-calls"
for a in "$@"; do case "$a" in --cwd-file=*) printf '%s' "$T_DIR/work/sub" > "\${a#--cwd-file=}" ;; esac; done
`,
	);
	chmodSync(path, 0o755);
	const over = {
		YEN_RESOURCES_DIR: join(dir, "res/yen"),
		YEN_SHELL_FEATURES: "path,title",
	};
	return { dir, env: { ...env, ...over } };
}

const FUNCTIONS = ["rm", "mktemp"]
	.map(
		(n) => `function ${n} { echo "user.${n}=called" >> $T_DIR/out; return 1; }`,
	)
	.join("\n");
/** Aliases that end after the integration loads; one that `y` kept would still run. */
const aliases = (names: string[]) => ({
	before: names
		.map((n) => `alias ${n}='echo user.${n}=called >> $T_DIR/out; true'`)
		.join("\n"),
	after: `unalias ${names.join(" ")}`,
});
const LINES = ["y here", 'echo "after_y=$PWD" >> $T_DIR/out', "exit"];

/** `y` changed the folder, called no user name and removed its file. */
function expectWorkingY(dir: string, out: Record<string, string>) {
	expect(out).toEqual({ after_y: join(dir, "work/sub") });
	const cwdFile = /^browse here --cwd-file=(\S*yazi-cwd\.\S+)\n$/.exec(
		readFileSync(join(dir, "browse-calls"), "utf8"),
	)?.[1];
	expect(cwdFile).toBeDefined();
	expect(existsSync(cwdFile ?? "")).toBe(false);
}

describe("zsh", () => {
	const run = (rc: string) => {
		const { dir, env } = pane();
		try {
			writeFileSync(join(dir, "z/.zshrc"), rc);
			writeFileSync(join(dir, "lines"), `${LINES.join("\n")}\n`);
			expectWorkingY(dir, underScript(dir, env, "/bin/zsh -d -i").out);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
	const rc = (before: string, after = "") =>
		zshrc(before, after).replace(
			/^source .*integration\.zsh"$/m,
			'source "$YEN_RESOURCES_DIR/shell-integration/zsh/yen-integration"',
		);

	test("y calls no rm or mktemp function of the user's", () => {
		run(rc(FUNCTIONS));
	}, 70_000);

	test("y holds no alias that was on when a .zshrc sourced the integration", () => {
		const user = aliases(["rm", "mktemp", "trap", "local", "setopt"]);
		run(rc(user.before, user.after));
	}, 70_000);
});

describe("bash", () => {
	const run = (rc: string, lines: string[]) => {
		const { dir, env } = pane();
		writeFileSync(join(dir, "bashrc"), rc);
		const shell = `/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`;
		return { dir, pane: underScript(dir, env, shell, lines) };
	};
	const SOURCE =
		'source "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"\n';

	// bash-preexec, which the engine loads, uses `local` and `trap` itself.
	const user = aliases(["rm", "mktemp"]);
	for (const [what, rc] of [
		["calls no rm or mktemp function of the user's", `${FUNCTIONS}\n${SOURCE}`],
		[
			"holds no alias that was on when a .bashrc sourced it",
			`${user.before}\n${SOURCE}${user.after}\n`,
		],
	] as const)
		test(`y ${what}`, () => {
			const { dir, pane: p } = run(rc, LINES);
			try {
				expectWorkingY(dir, p.out);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}, 70_000);

	test("y and browse answer under set -u when the pane variables are missing", () => {
		const { dir, pane: p } = run(SOURCE, [
			"set -u",
			"unset YEN_BIN_DIR",
			"browse there; echo status=$? >> $T_DIR/out",
			"unset YEN_RESOURCES_DIR",
			"y; echo y_status=$? >> $T_DIR/out",
			"set +u; exit",
		]);
		try {
			// The engine's own hook reads BASHPID, which bash 3.2 does not have.
			expect(p.tty).not.toMatch(/YEN_\w+: unbound variable/);
			expect(p.tty).toContain("y: YEN's browse was not found");
			expect(p.out).toEqual({ status: "0", y_status: "127" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
