// Synthetic runtime-capture fixture: a short home, a scratch engine config and a
// zsh startup that records what the shell sees; it reads no operator file.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { QUERIES, TRAILING } from "./query-replies";
import { sudoStubScript } from "./sudo-stub";

/** Every byte as a `printf %b` octal escape, so no query can leave its quotes. */
const octal = (bytes: string) =>
	[...Buffer.from(bytes, "latin1")]
		.map((b) => `\\0${b.toString(8).padStart(3, "0")}`)
		.join("");

// A Unix socket path holds at most 103 bytes, so the fixture home is short.
const FIXTURE_PARENT = "/tmp";

const CONFIG = `# Synthetic reference-capture config.
window-save-state = never
confirm-close-surface = false
macos-applescript = true
shell-integration-features = sudo
`;

// Runs once at the first prompt. It writes only under $P1_OUT, asks the
// terminal the queries of lib/query-replies.ts over its own tty, then replaces
// the shell with a sleep so a stray keystroke runs nothing.
const ZSHRC = `HISTFILE="$ZDOTDIR/.zsh_history"
_p1_queries=(
${QUERIES.map((q) => `  ${q.name} '${octal(q.bytes)}'`).join("\n")}
)
# Read until the terminal is quiet, not until a terminator: a reply that comes
# twice must reach the record. $1 is the wait for the first byte.
_p1_read_reply() {
  local c h
  REPLY=""
  read -rsk1 -t $1 c || return 0
  while :; do
    printf -v h '%02x' "'$c"
    REPLY+=$h
    (( \${#REPLY} < 1024 )) && read -rsk1 -t 0.3 c || return 0
  done
}
_p1_ask_terminal() {
  local LC_ALL=C saved name query REPLY
  saved=$(stty -g < /dev/tty)
  stty raw -echo < /dev/tty
  _p1_read_reply 0.3
  for name query in "\${_p1_queries[@]}"; do
    printf '%b' "$query" > /dev/tty
    _p1_read_reply 2
    print -r -- "$name=$REPLY"
  done > "$P1_OUT/replies.txt"
  _p1_read_reply 1
  print -r -- "${TRAILING}=$REPLY" >> "$P1_OUT/replies.txt"
  stty "$saved" < /dev/tty
}
# The harness reads the process tree once probe-env exists and then writes
# tree-snapshot, so login and zsh are both still in the tree it reads. The wait
# is bounded: with no answer the probe goes on, and zsh is replaced by a sleep
# in every case.
_p1_wait_snapshot() {
  local -i _p1_n=0
  while (( _p1_n < \${P1_SNAPSHOT_WAIT_TENTHS:-100} )) && [[ ! -e "$P1_OUT/tree-snapshot" ]]; do
    /bin/sleep 0.1
    (( _p1_n += 1 ))
  done
  return 0
}
# The harness sends no Apple event: it writes the copy's own dictionary script
# to relay-req, and this pane, the copy's first, answers it (lib/guest-capture.ts).
_p1_relay() {
  [[ -x "$P1_OUT/relay" && -e "$P1_OUT/relay-req" && ! -e "$P1_OUT/relay-ans" ]] || return 0
  "$P1_OUT/relay"
}
# The harness writes probe-go once it has counted exactly one terminal window,
# so two shells never probe at once. With no go the probe runs nothing. The
# shell starts with the app's first window, before the harness has its pid, so
# the wait is long.
_p1_wait_go() {
  local -i _p1_n=0
  while (( _p1_n < \${P1_GO_WAIT_TENTHS:-1200} )) && [[ ! -e "$P1_OUT/probe-go" ]]; do
    _p1_relay
    /bin/sleep 0.1
    (( _p1_n += 1 ))
  done
  [[ -e "$P1_OUT/probe-go" ]]
}
_p1_probe() {
  [[ -e "$P1_OUT/done" ]] && return
  _p1_wait_go || { : > "$P1_OUT/probe-skipped"; exec /bin/sleep 600; }
  {
    print -r -- "zsh_version=$ZSH_VERSION"
    print -r -- "pid=$$"
    print -r -- "ppid=$PPID"
    print -r -- "tty=$(tty)"
    print -r -- "login=$([[ -o login ]] && print 1 || print 0)"
    print -r -- "interactive=$([[ -o interactive ]] && print 1 || print 0)"
    print -r -- "yen_precmd=\${+functions[_yen_precmd]}"
    print -r -- "yen_preexec=\${+functions[_yen_preexec]}"
    print -r -- "yen_chpwd=\${+functions[_yen_report_pwd]}"
    print -r -- "yen_deferred_init=\${+functions[_yen_deferred_init]}"
    print -r -- "columns=$COLUMNS"
    print -r -- "lines=$LINES"
  } > "$P1_OUT/shell.txt"
  env > "$P1_OUT/env.txt"
  local _yv="" _ye=127
  if [[ -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    _yv=$("$YEN_BIN_DIR/yen" version 2>/dev/null)
    _ye=$?
  fi
  local _yw=""
  _yw=$(command -v yen 2>/dev/null || true)
  {
    print -r -- "yen_cli_exit=$_ye"
    print -r -- "yen_cli_version=$_yv"
    print -r -- "yen_which=$_yw"
  } >> "$P1_OUT/shell.txt"
  if (( \${+functions[_yen_preexec]} && \${+functions[_yen_precmd]} )); then
    exec {P1_OSC_FD}>"$P1_OUT/osc133-hook.txt"
    local _p1_osc_fd_saved=$_yen_fd
    _yen_fd=$P1_OSC_FD
    _yen_preexec true
    command true
    _yen_precmd
    _yen_preexec false
    command false
    _yen_precmd
    _yen_fd=$_p1_osc_fd_saved
    exec {P1_OSC_FD}>&-
  else
    : > "$P1_OUT/osc133-hook.txt"
  fi
  # The integration keeps OSC 133 A in PS1 once _yen_precmd runs last.
  print -r -- "yen_ps1_osc133_a=$([[ $PS1 == *$'\\e]133;A'* ]] && print 1 || print 0)" >> "$P1_OUT/shell.txt"
  if (( \${+functions[_yen_report_pwd]} )); then
    mkdir -p "$P1_OUT/tree/a b"
    exec {P1_OSC7_FD}>"$P1_OUT/osc7-spaced.txt"
    local _p1_osc7_fd_saved=$_yen_fd
    _yen_fd=$P1_OSC7_FD
    cd -- "$P1_OUT/tree/a b"
    _yen_fd=$_p1_osc7_fd_saved
    exec {P1_OSC7_FD}>&-
    print -r -- "yen_cd_spaced_pwd=$PWD" >> "$P1_OUT/shell.txt"
  else
    : > "$P1_OUT/osc7-spaced.txt"
  fi
  if [[ -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    TERM_PROGRAM=other "$YEN_BIN_DIR/yen" reload > "$P1_OUT/reload-other.txt" 2>&1
  else
    : > "$P1_OUT/reload-other.txt"
  fi
  print -r -- "yen_reload_other_exit=$?" >> "$P1_OUT/shell.txt"
  # Safe only because the clone holds no other YEN: 1.313's reload signals the
  # first process whose path holds YEN.app/Contents/MacOS/yen.
  if [[ -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    "$YEN_BIN_DIR/yen" reload > "$P1_OUT/reload-own.txt" 2>&1
    print -r -- "yen_reload_own_exit=$?" >> "$P1_OUT/shell.txt"
  fi
  # makeFixture wrote the stub (lib/sudo-stub.ts): one log line per call.
  : > "$P1_OUT/sudo-stub.log"
  PATH="$P1_OUT/stub-bin:$PATH"
  print -r -- "yen_sudo_fn=\${+functions[sudo]}" >> "$P1_OUT/shell.txt"
  if (( \${+functions[sudo]} )); then
    sudo ls >/dev/null 2>&1
    sudo -e f >/dev/null 2>&1
    sudo --edit g >/dev/null 2>&1
  fi
  print -r -- "yen_y_fn=\${+functions[y]}" >> "$P1_OUT/shell.txt"
  print -r -- "yen_browse_fn=\${+functions[browse]}" >> "$P1_OUT/shell.txt"
  if (( \${+functions[y]} )); then
    mkdir -p "$P1_OUT/tree/a/b" "$P1_OUT/fake-resources/bin"
    print -rn -- $'#!/bin/sh\\ncwdfile=""\\nfor a in "$@"; do\\n  case "$a" in --cwd-file=*) cwdfile="\${a#--cwd-file=}";; esac\\ndone\\nif [ -n "$cwdfile" ] && [ -n "$P1_STUB_TREE" ]; then\\n  printf "%s\\\\n" "$P1_STUB_TREE" > "$cwdfile"\\nfi\\nexit 0\\n' > "$P1_OUT/fake-resources/bin/browse"
    chmod +x "$P1_OUT/fake-resources/bin/browse"
    export P1_STUB_TREE="$P1_OUT/tree/a/b"
    # 2.000 looks in YEN_BIN_DIR first and 1.313 in YEN_RESOURCES_DIR/bin.
    YEN_BIN_DIR="$P1_OUT/fake-resources/bin" YEN_RESOURCES_DIR="$P1_OUT/fake-resources" y >/dev/null 2>&1 || true
    print -r -- "yen_y_cd_pwd=$PWD" >> "$P1_OUT/shell.txt"
  fi
  if [[ -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    "$YEN_BIN_DIR/yen" pane cwd "$P1_OUT/tree/a/b" > "$P1_OUT/pane-cwd.txt" 2>&1
    print -r -- "yen_pane_cwd_exit=$?" >> "$P1_OUT/shell.txt"
  fi
  _p1_ask_terminal
  : > "$P1_OUT/probe-env"
  _p1_wait_snapshot
  : > "$P1_OUT/done"
  # Stray keystrokes after the probe reach a sleep, never a shell.
  exec /bin/sleep 600
}
precmd_functions+=(_p1_probe)
`;

// Runs once at the first prompt after bash integration and .bashrc finish.
const BASHRC = `_yen_fixture_source_integration() {
  local resources="\${YEN_RESOURCES_DIR:-}"
  local script="$resources/shell-integration/bash/yen.bash"
  [[ -n "$resources" && -r "$script" ]] && source "$script"
}
_yen_fixture_source_integration
if [[ -z "\${__yen_fixture_rc_seen:-}" ]]; then
  __yen_fixture_rc_seen=1
  if [[ -n "\${P1_OUT:-}" ]]; then
    echo 1 > "$P1_OUT/bash-rcfile-marker.txt"
  fi
fi
_p1_histfile_exported() {
  export -p | grep -q 'declare -x HISTFILE=' && echo 1 || echo 0
}
_p1_bash_relay() {
  [[ -x "$P1_OUT/relay" && -e "$P1_OUT/relay-req" && ! -e "$P1_OUT/relay-ans" ]] || return 0
  "$P1_OUT/relay"
}
_p1_bash_wait_go() {
  local n=0
  while [[ $n -lt \${P1_GO_WAIT_TENTHS:-1200} && ! -e "$P1_OUT/probe-go" ]]; do
    _p1_bash_relay
    /bin/sleep 0.1
    n=$((n + 1))
  done
  [[ -e "$P1_OUT/probe-go" ]]
}
_p1_bash_probe() {
  [[ -e "$P1_OUT/done" ]] && return
  _p1_bash_wait_go || { : > "$P1_OUT/probe-skipped"; exec /bin/sleep 600; }
  {
    echo "bash_version=$BASH_VERSION"
    echo "login=$(shopt -q login_shell && echo 1 || echo 0)"
    echo "interactive=$([[ $- == *i* ]] && echo 1 || echo 0)"
    echo "bash_rcfile_marker=$(cat "$P1_OUT/bash-rcfile-marker.txt" 2>/dev/null || echo 0)"
    echo "histfile_exported=$(_p1_histfile_exported)"
    echo "yen_y_fn=$(type -t y 2>/dev/null || echo missing)"
  } > "$P1_OUT/shell.txt"
  env > "$P1_OUT/env.txt"
  : > "$P1_OUT/probe-env"
  : > "$P1_OUT/done"
  exec /bin/sleep 600
}
PROMPT_COMMAND=_p1_bash_probe
`;

// The fixture's relay: one request, the copy's own dictionary script
// that the harness wrote after its one-copy check, answered once.
const RELAY = `#!/bin/sh
/usr/bin/osascript "$P1_OUT/relay-req" > "$P1_OUT/relay-ans.part" 2>&1
echo "relay_exit=$?" >> "$P1_OUT/relay-ans.part"
/bin/mv "$P1_OUT/relay-ans.part" "$P1_OUT/relay-ans"
`;

export type FixtureEntryShell = "zsh" | "bash";

export interface Fixture {
	home: string;
	zdotdir: string;
	out: string;
	entryShell: FixtureEntryShell;
}

export interface MakeFixtureOptions {
	entryShell?: FixtureEntryShell;
}

/** The fixture config file, relative to the fixture home. */
export const FIXTURE_CONFIG =
	"Library/Application Support/com.yenchat.yen/config.yen";

/**
 * The fixture config as written, for the record: every setting line, in
 * order, comments and blank lines left out, each passed through `clean`.
 */
export function fixtureConfigLines(
	text: string,
	clean: (value: string) => string,
): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"))
		.map(clean);
}

export function makeFixture(options: MakeFixtureOptions = {}): Fixture {
	const entryShell = options.entryShell ?? "zsh";
	const home = mkdtempSync(join(FIXTURE_PARENT, "yp1-"));
	const support = join(home, "Library/Application Support/com.yenchat.yen");
	const zdotdir = join(home, "zdot");
	const out = join(home, "out");
	const bashRc = join(home, ".bashrc");
	for (const dir of [support, zdotdir, out])
		mkdirSync(dir, { recursive: true });
	const config =
		entryShell === "bash"
			? `${CONFIG}macos-dock-drop-behavior = new-window\ncommand = direct:/bin/bash --rcfile ${bashRc}\n`
			: CONFIG;
	writeFileSync(join(home, FIXTURE_CONFIG), config);
	writeFileSync(join(zdotdir, ".zshrc"), ZSHRC);
	const stubBin = join(out, "stub-bin");
	mkdirSync(stubBin);
	writeFileSync(
		join(stubBin, "sudo"),
		sudoStubScript(join(out, "sudo-stub.log")),
		{ mode: 0o755 },
	);
	if (entryShell === "bash") {
		writeFileSync(bashRc, BASHRC);
	}
	writeFileSync(join(out, "relay"), RELAY, { mode: 0o755 });
	return { home, zdotdir, out, entryShell };
}

/** Whether the path is a fixture home this module makes: `mkdtemp` of `yp1-` under /tmp. */
export function isFixtureHome(path: string): boolean {
	return /^(?:\/private)?\/tmp\/yp1-[A-Za-z0-9]{6}$/.test(path);
}
