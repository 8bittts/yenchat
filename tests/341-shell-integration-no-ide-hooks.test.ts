import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// YEN 2.000 removes the IDE hooks from the shell integration (_docs/todos.md,
// IDE removal). A new pane's shell starts no background process at startup or
// on `cd`, exports no YEN_IDE_* or YEN_PROJECT_* variable, defines no `??`,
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
const RETIRED_TAIL =
	": retired YEN command; use the dedicated app or current workflow instead";
const NO_FORK = "(version 1)(allow default)(deny process-fork)";

interface Pane {
	dir: string;
	/** What the typed lines wrote, one `key=value` per line. */
	out: Record<string, string>;
	/** Each call that reached the resource folder's `yen`. */
	calls: string[];
	/** Files the shell left in its temporary folder. */
	tmp: string[];
	/** The terminal's transcript. */
	tty: string;
	status: number | null;
}

function scratch(): { dir: string; env: Record<string, string> } {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-no-ide-hooks-")));
	for (const sub of ["home", "z", "tmp", "res/bin", "work/sub", "shell"])
		mkdirSync(join(dir, sub), { recursive: true });
	const yen = join(dir, "res/bin/yen");
	writeFileSync(
		yen,
		`#!/bin/bash\nprintf '%s\\n' "$*" >> '${dir}/calls'\nsleep 2\n`,
	);
	chmodSync(yen, 0o755);
	return {
		dir,
		env: {
			HOME: join(dir, "home"),
			NODE_ENV: "test",
			PATH: "/usr/bin:/bin",
			TERM: "xterm",
			TMPDIR: join(dir, "tmp"),
			T_DIR: dir,
			YEN_BIN_DIR: join(dir, "res/bin"),
			YEN_RESOURCES_DIR: join(dir, "res"),
			YEN_WELCOME_SHOWN: "1",
			ZDOTDIR: join(dir, "z"),
		},
	};
}

/** Runs `shell` under script(1) until it ends; `lines` reach it as typed input or through `T_DIR/lines`. */
function underScript(
	dir: string,
	env: Record<string, string>,
	shell: string,
	typeahead: string[] = [],
): Pane {
	const ended = join(dir, "ended");
	const typed = typeahead.length
		? `printf '%s\\n' ${typeahead.map((l) => `'${l.replaceAll("'", "'\\''")}'`).join(" ")}; `
		: "";
	const r = spawnSync(
		"/bin/sh",
		[
			"-c",
			`{ ${typed}while [ ! -e '${ended}' ]; do sleep 0.2; done; } | { perl -e 'alarm 50; exec @ARGV' /usr/bin/script -q /dev/null ${shell} > '${dir}/tty' 2>&1; rc=$?; : > '${ended}'; exit $rc; }`,
		],
		{ cwd: join(dir, "work"), encoding: "utf8", env, timeout: 60_000 },
	);
	const read = (name: string) =>
		existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "";
	return {
		dir,
		out: Object.fromEntries(
			read("out")
				.split("\n")
				.filter((l) => l.includes("="))
				.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
		),
		calls: read("calls").split("\n").filter(Boolean),
		tmp: readdirSync(join(dir, "tmp")).sort(),
		tty: read("tty"),
		status: r.status,
	};
}

// Each prompt takes the next line of T_DIR/lines through zle, with builtins
// only, so a run with fork(2) denied sees only what the integration starts.
const ZSHRC = `YEN_IDE_AUTO_HISTORY=1
YEN_IDE_AUTO_ENV=1
source "$T_DIR/shell/integration.zsh"
zmodload zsh/mapfile
_t_lines=("\${(@f)mapfile[$T_DIR/lines]}")
_t_n=0
_t_feed() {
  (( $+widgets[_t_prior_init] )) && zle _t_prior_init
  _t_n=$(( _t_n + 1 ))
  local line="\${_t_lines[$_t_n]}"
  if [[ -n "$line" ]]; then BUFFER=$line; zle .accept-line; fi
}
_t_precmd() {
  if [[ "\${widgets[zle-line-init]}" != "user:_t_feed" ]]; then
    (( $+widgets[zle-line-init] )) && zle -A zle-line-init _t_prior_init
    zle -N zle-line-init _t_feed
  fi
}
typeset -ga precmd_functions
precmd_functions+=(_t_precmd)
`;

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
				`yenide${RETIRED_TAIL}\nyenwhy${RETIRED_TAIL}\n`,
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

// bash-preexec runs precmd_functions before each prompt; this stand-in does
// only that, so the test does not need the vendored engine tree.
const BASH_PREEXEC = `precmd_functions=()
preexec_functions=()
__t_prompt() { local s=$? f; for f in "\${precmd_functions[@]}"; do "$f" "$s"; done; }
PROMPT_COMMAND=__t_prompt
`;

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
				`yenide${RETIRED_TAIL}\nyenwhy${RETIRED_TAIL}\n`,
			);
			expect(pane.calls).toEqual([]);
			expect(pane.tmp).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 70_000);
});
