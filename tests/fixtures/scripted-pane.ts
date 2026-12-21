import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What an interactive shell under script(1) left behind. */
export interface Pane {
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

/**
 * A folder with a home, a ZDOTDIR, a temporary folder and a resource folder
 * whose `yen` records every call, and the environment of a YEN pane that
 * points at them.
 */
export function scratch(prefix: string): {
	dir: string;
	env: NodeJS.ProcessEnv;
} {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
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
			ZDOTDIR: join(dir, "z"),
		},
	};
}

/** Runs `shell` under script(1) until it ends; `lines` reach it as typed input or through `T_DIR/lines`. */
export function underScript(
	dir: string,
	env: NodeJS.ProcessEnv,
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

/**
 * A zshrc that sources the integration at `T_DIR/shell/integration.zsh`
 * between `before` and `after`, then feeds each line of `T_DIR/lines` to a
 * prompt through zle with builtins only, so a run with fork(2) denied sees only
 * what the integration starts.
 */
export const zshrc = (before = "", after = "") => `${before}
source "$T_DIR/shell/integration.zsh"
${after}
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

/**
 * bash-preexec runs precmd_functions before each prompt; this stand-in does
 * only that, so a test does not need the vendored engine tree.
 */
export const BASH_PREEXEC = `precmd_functions=()
preexec_functions=()
__t_prompt() { local s=$? f; for f in "\${precmd_functions[@]}"; do "$f" "$s"; done; }
PROMPT_COMMAND=__t_prompt
`;
