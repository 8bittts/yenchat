import { describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	BASH_PREEXEC,
	type Pane,
	scratch as paneScratch,
	underScript,
	zshrc,
} from "./fixtures/scripted-pane";

// YEN 2.000 removes the IDE hooks from the shell integration (_docs/todos.md,
// IDE removal). A new pane's shell starts no background process at startup or
// on `cd`, exports no YEN_IDE_* or YEN_PROJECT_* variable, defines no `??`
// and no `yenide` or `yenwhy` (2.000 is a reset: a removed name is unknown),
// and in bash leaves the user's own EXIT trap as the user set it. The shells
// here are interactive under script(1), so each typed line runs at a real
// prompt with the real hooks; the home, the temporary folder and the CLI are
// the test's own. The `yen` in the resource folder records every call, and the
// user's rc file opts in to the 1.313 history and env hooks to prove that
// nothing reads them any more.

const INTEGRATIONS = join(
	import.meta.dir,
	"../yen-terminal/customizations/shell-integration",
);
const NO_FORK = "(version 1)(allow default)(deny process-fork)";

const scratch = () => paneScratch("yen-no-ide-hooks-");

// The user's rc file opts in to the 1.313 history and env hooks.
const ZSHRC = zshrc("YEN_IDE_AUTO_HISTORY=1\nYEN_IDE_AUTO_ENV=1");

const ZSH_VARS = `\${(j:,:)\${(@ok)parameters[(I)YEN_(IDE|PROJECT)_*]}}`;

function zshPane(lines: string[], sandboxed: boolean): Pane {
	const { dir, env } = scratch();
	try {
		copyFileSync(
			join(INTEGRATIONS, "zsh/yen-integration.zsh"),
			join(dir, "shell/integration.zsh"),
		);
		writeFileSync(join(dir, "z/.zshrc"), ZSHRC);
		writeFileSync(join(dir, "lines"), `${lines.join("\n")}\n`);
		const zsh = sandboxed
			? `/usr/bin/sandbox-exec -p '${NO_FORK}' /bin/zsh -d -i`
			: "/bin/zsh -d -i";
		return underScript(dir, env, zsh);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const ZSH_LINES = [
	`print -r -- "start.vars=${ZSH_VARS}" >> $T_DIR/out`,
	"cd $T_DIR/work/sub",
	`print -r -- "cd.vars=${ZSH_VARS}" >> $T_DIR/out`,
	`print -r -- "cd.exported=\${(j:,:)\${(@M)\${(f)"$(export)"}:#YEN_(IDE|PROJECT)_*}}" >> $T_DIR/out`,
	"yenide doctor 2>> $T_DIR/err; print -r -- yenide=$? >> $T_DIR/out",
	"yenwhy 2>> $T_DIR/err; print -r -- yenwhy=$? >> $T_DIR/out",
	`print -r -- "alias=\${+aliases[??]}" >> $T_DIR/out`,
	`print -r -- "zshexit=\${(j:,:)zshexit_functions}" >> $T_DIR/out`,
	"exit",
];

describe("an interactive zsh with the integration", () => {
	test("starts no yen at startup or on cd, sets no IDE variable and keeps no IDE exit hook", () => {
		const { dir, env } = scratch();
		try {
			copyFileSync(
				join(INTEGRATIONS, "zsh/yen-integration.zsh"),
				join(dir, "shell/integration.zsh"),
			);
			writeFileSync(join(dir, "z/.zshrc"), ZSHRC);
			writeFileSync(join(dir, "lines"), `${ZSH_LINES.join("\n")}\n`);
			const pane = underScript(dir, env, "/bin/zsh -d -i");
			expect(pane.status).toBe(0);
			expect(pane.out).toEqual({
				"start.vars": "YEN_IDE_AUTO_ENV,YEN_IDE_AUTO_HISTORY",
				"cd.vars": "YEN_IDE_AUTO_ENV,YEN_IDE_AUTO_HISTORY",
				"cd.exported": "",
				yenide: "127",
				yenwhy: "127",
				alias: "0",
				zshexit: "",
			});
			expect(readFileSync(join(dir, "err"), "utf8")).toBe(
				"zsh: command not found: yenide\nzsh: command not found: yenwhy\n",
			);
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);

	test("forks no process at startup, at a prompt or on cd", () => {
		const pane = zshPane(
			[
				"cd $T_DIR/work/sub",
				"print -r -- marker=reached >> $T_DIR/out",
				"cd $T_DIR",
				"exit",
			],
			true,
		);
		expect(pane.out).toEqual({ marker: "reached" });
		expect(pane.tty).not.toContain("fork failed");
		expect(pane.status).toBe(0);
	}, 70_000);

	test("the same run reports a fork that a typed line makes", () => {
		const pane = zshPane(
			[
				'print -r -- "made=$(print x)" >> $T_DIR/out',
				"print -r -- marker=reached >> $T_DIR/out",
				"exit",
			],
			true,
		);
		expect(pane.out.marker).toBe("reached");
		expect(pane.tty).toContain("fork failed");
	}, 70_000);
});

const BASHRC = `YEN_IDE_AUTO_HISTORY=1
YEN_IDE_AUTO_ENV=1
trap 'echo user-exit >> "$T_DIR/out"' EXIT
source "$T_DIR/shell/yen-integration.bash"
`;

describe("an interactive bash with the integration", () => {
	test("starts no yen at startup or on cd, sets no IDE variable and keeps the user's EXIT trap", () => {
		const { dir, env } = scratch();
		try {
			copyFileSync(
				join(INTEGRATIONS, "bash/yen-integration.bash"),
				join(dir, "shell/yen-integration.bash"),
			);
			writeFileSync(join(dir, "shell/bash-preexec.sh"), BASH_PREEXEC);
			writeFileSync(join(dir, "bashrc"), BASHRC);
			const vars = (key: string) =>
				`echo "${key}=$(compgen -v | grep -E '^YEN_(IDE|PROJECT)_' | tr '\\n' ,)" >> $T_DIR/out`;
			const pane = underScript(
				dir,
				env,
				`/bin/bash --noprofile --rcfile '${join(dir, "bashrc")}' -i`,
				[
					vars("start.vars"),
					"cd $T_DIR/work/sub",
					vars("cd.vars"),
					`echo "cd.exported=$(export -p | grep -cE ' YEN_(IDE|PROJECT)_')" >> $T_DIR/out`,
					"__yen_preexec 'make test'",
					"yenide doctor 2>> $T_DIR/err; echo yenide=$? >> $T_DIR/out",
					"yenwhy 2>> $T_DIR/err; echo yenwhy=$? >> $T_DIR/out",
					"alias '??' > /dev/null 2>&1; echo alias=$? >> $T_DIR/out",
					`echo "exittrap=$(trap -p EXIT)" >> $T_DIR/out`,
					"exit 7",
				],
			);
			expect(pane.status).toBe(7);
			expect(pane.out).toEqual({
				"start.vars": "YEN_IDE_AUTO_ENV,YEN_IDE_AUTO_HISTORY,",
				"cd.vars": "YEN_IDE_AUTO_ENV,YEN_IDE_AUTO_HISTORY,",
				"cd.exported": "0",
				yenide: "127",
				yenwhy: "127",
				alias: "1",
				exittrap: `trap -- 'echo user-exit >> "$T_DIR/out"' EXIT`,
			});
			expect(readFileSync(join(dir, "out"), "utf8")).toEndWith("user-exit\n");
			expect(readFileSync(join(dir, "err"), "utf8")).toBe(
				"bash: yenide: command not found\nbash: yenwhy: command not found\n",
			);
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
