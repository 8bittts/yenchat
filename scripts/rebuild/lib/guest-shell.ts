// The shell probes of the guest harness (`_docs/16-rebuild.md` → Reference
// runs in the guest): at its first prompt the pane shell of the app under
// test records the names of its environment variables and its terminal
// identity, so the guest can back the Phase 1 capture's `shell` facts.
// A value is recorded only for YEN's own terminal constants and only when it
// is a short plain token; a path is recorded as a class.

import type { AppProbe } from "./guest-run";

/** Identity variables whose value YEN defines as a constant. */
export const SHELL_CONSTANTS = [
	"COLORTERM",
	"TERM",
	"TERM_PROGRAM",
	"TERM_PROGRAM_VERSION",
] as const;
/** Identity variables whose value is a path, recorded as a class. */
export const SHELL_PATHS = ["TERMINFO"] as const;
/** The classes a path value becomes; `<unset>` when the variable is absent. */
export const PATH_CLASSES = [
	"<bundle>",
	"<home>",
	"<tmp>",
	"<other>",
	"<unset>",
] as const;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CONSTANT = /^[A-Za-z0-9._-]{1,32}$/;

/**
 * The zsh fragment the probe appends to the pane's `.zshrc`. Its precmd
 * function runs once and writes `shell-names.txt` (one variable name per
 * line, from the process environment) and `shell-identity.txt` into `dir`.
 */
export function shellRcFragment(dir: string): string {
	const constants = SHELL_CONSTANTS.join(" ");
	const paths = SHELL_PATHS.map(
		(name) => `  _yen_probe_class "\${${name}-}" ${name}`,
	).join("\n");
	return `_yen_probe_class() {
  local v=$1 class
  if [[ -z "$v" ]]; then class="<unset>"
  elif [[ "$v" == /Applications/YEN.app/* ]]; then class="<bundle>"
  elif [[ "$v" == "$HOME"/* ]]; then class="<home>"
  elif [[ "$v" == /tmp/* || "$v" == /private/tmp/* || "$v" == /private/var/folders/* || "$v" == /var/folders/* ]]; then class="<tmp>"
  else class="<other>"; fi
  print -r -- "$2=$class"
}
_yen_probe_shell() {
  [[ -e "${dir}/shell-done" ]] && return
  : > "${dir}/shell-done"
  /usr/bin/perl -e 'print "$_\\n" for sort keys %ENV' > "${dir}/shell-names.txt"
  {
    local n v
    for n in ${constants}; do
      v=\${(P)n-}
      if [[ -z "$v" ]]; then print -r -- "$n=<unset>"
      elif [[ "$v" =~ '^[A-Za-z0-9._-]{1,32}$' ]]; then print -r -- "$n=$v"
      else print -r -- "$n=<other>"; fi
    done
${paths}
    print -r -- "login=$([[ -o login ]] && print 1 || print 0)"
    print -r -- "interactive=$([[ -o interactive ]] && print 1 || print 0)"
    print -r -- "yen_precmd=\${+functions[_yen_precmd]}"
  } > "${dir}/shell-identity.txt"
}
typeset -ga precmd_functions
precmd_functions+=(_yen_probe_shell)
`;
}

/**
 * The lines of the app watch that print the fragment's files as markers:
 * `shell_recorded`, `shell_env_names` (valid names only, comma-terminated)
 * and one `shell_id_<key>` per identity line.
 */
export function shellMarkersScript(dir: string): string {
	return `if [ -f "${dir}/shell-names.txt" ] && [ -f "${dir}/shell-identity.txt" ]; then
echo "shell_recorded=yes"
echo "shell_env_names=$(grep -E '^[A-Za-z_][A-Za-z0-9_]*$' "${dir}/shell-names.txt" | tr '\\n' ',')"
sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=\\(.*\\)$/shell_id_\\1=\\2/p' "${dir}/shell-identity.txt"
else echo "shell_recorded=no"; fi
`;
}

export interface ShellFacts {
	environment_names: string[];
	identity: Record<string, string>;
}

export interface ShellProbeFacts {
	sessions: { probe: "on" | "off"; value: string };
	shell: ShellFacts & {
		interactive: boolean;
		login: boolean;
		yen_precmd_loaded: boolean;
	};
}

function checkSessions(home: Map<string, string>, want: string): void {
	if (
		home.get("sessions_type") !== "boolean" ||
		home.get("sessions_value") !== want
	)
		throw new Error(
			`the sessions preference read back ${home.get("sessions_type")}:${home.get("sessions_value")}, not boolean:${want}`,
		);
}

function namesOf(watched: Map<string, string>): string[] {
	if (watched.get("shell_recorded") !== "yes")
		throw new Error("the pane shell recorded no shell facts");
	const names = (watched.get("shell_env_names") ?? "")
		.split(",")
		.filter(Boolean);
	if (names.length === 0)
		throw new Error("the pane shell recorded no environment names");
	for (const n of names)
		if (!NAME.test(n)) throw new Error(`${n} is not a variable name`);
	return [...new Set(names)].sort();
}

const constantOk = (v: string) =>
	CONSTANT.test(v) || v === "<unset>" || v === "<other>";
const classOk = (v: string) => (PATH_CLASSES as readonly string[]).includes(v);

function identityOf(watched: Map<string, string>): Record<string, string> {
	const identity: Record<string, string> = {};
	const read = (key: string, ok: (v: string) => boolean, what: string) => {
		const v = watched.get(`shell_id_${key}`) ?? "";
		if (!ok(v)) throw new Error(`${key} is not ${what}: ${v || "none"}`);
		identity[key] = v;
	};
	for (const key of SHELL_CONSTANTS)
		read(key, constantOk, "a constant or a class");
	for (const key of SHELL_PATHS) read(key, classOk, "a path class");
	return identity;
}

/** A 0-or-1 line of the identity file; anything else means the fragment did not run as written. */
function flagOf(watched: Map<string, string>, key: string): boolean {
	const v = watched.get(`shell_id_${key}`);
	if (v !== "0" && v !== "1")
		throw new Error(`the shell's ${key} flag is ${v ?? "absent"}, not 0 or 1`);
	return v === "1";
}

/**
 * The shell facts of a shell probe's watch, with the sessions preference the
 * home step read back; throws when the watch cannot back them.
 */
export function shellFactsOf(
	watched: Map<string, string>,
	home: Map<string, string>,
	spec: AppProbe,
): ShellProbeFacts {
	const want = spec.sessions ? "1" : "0";
	checkSessions(home, want);
	return {
		sessions: { probe: spec.sessions ? "on" : "off", value: want },
		shell: {
			environment_names: namesOf(watched),
			identity: identityOf(watched),
			interactive: flagOf(watched, "interactive"),
			login: flagOf(watched, "login"),
			yen_precmd_loaded: flagOf(watched, "yen_precmd"),
		},
	};
}
