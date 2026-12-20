// Synthetic runtime-capture fixture: a short home, a scratch engine config and a
// zsh startup that records what the shell sees; it reads no operator file.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sudoStubScript } from "./sudo-stub";

// A Unix socket path holds at most 103 bytes, so the fixture home is short.
const FIXTURE_PARENT = "/tmp";

const CONFIG = `# Synthetic reference-capture config.
window-save-state = never
initial-window = false
confirm-close-surface = false
macos-applescript = true
shell-integration-features = cursor:blink,path,title,sudo
`;

// Runs once at the first prompt. It writes only under $P1_OUT, asks the
// terminal for its identity over its own tty (XTVERSION, DA1 and DA2), then
// replaces the shell with a sleep so a stray keystroke runs nothing.
const ZSHENV = `# The engine should pass sudo in YEN_SHELL_FEATURES from fixture config; when a
# local build omits it, keep the probe aligned with the committed candidate contract.
export YEN_SHELL_FEATURES='cursor:blink,path,title,sudo'
`;

const ZSHRC = `HISTFILE="$ZDOTDIR/.zsh_history"
_p1_query() {
  local name=$1 query=$2 stop=$3 reply="" c
  print -rn -- "$query" > /dev/tty
  while read -s -t 2 -k 1 c < /dev/tty; do
    reply+=$c
    [[ $c == "$stop" ]] && break
  done
  print -r -- "$name=$(print -rn -- "$reply" | od -An -tx1 | tr -d ' \\n')" >> "$P1_OUT/replies.txt"
}
_p1_link_lines() {
  [[ -e "$P1_OUT/done" ]] || return
  [[ -e "$P1_OUT/link-lines-printed" ]] && return
  {
    print -r -- "columns=$COLUMNS"
    print -r -- "lines=$LINES"
  } > "$P1_OUT/link-term-size.txt"
  # The capture names the link to show in link-kind and clicks a point inside
  # the first cells, so the link fills the top four rows from column 0. Both
  # targets are under the reserved .invalid name: a hand-off to the default
  # browser or mail handler reaches no real site and names no real address.
  local kind=https _p1_row
  [[ -r "$P1_OUT/link-kind" ]] && kind=$(<"$P1_OUT/link-kind")
  print -n $'\\e[H\\e[2J'
  for _p1_row in 1 2 3 4; do
    if [[ $kind == mailto ]]; then
      print -r -- "mailto:fixture@link-fixture.invalid"
    else
      printf '%b' $'\\e]8;;https://link-fixture.invalid/\\ahttps://link-fixture.invalid/\\e]8;;\\a\\n'
    fi
  done
  print -r -- "$kind" > "$P1_OUT/link-lines-printed"
  # The links stay on screen; a stray keystroke reaches a sleep, never a shell.
  exec /bin/sleep 600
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
# In a guest run (lib/guest-capture.ts) the harness sends no Apple event: it
# writes the copy's own dictionary script to relay-req, and this pane, the
# copy's first, answers through the relay program that only a guest fixture
# holds. A host fixture has no relay program, so its shell sends nothing.
_p1_relay() {
  [[ -x "$P1_OUT/relay" && -e "$P1_OUT/relay-req" && ! -e "$P1_OUT/relay-ans" ]] || return 0
  "$P1_OUT/relay"
}
# The harness writes probe-go once it has counted exactly one terminal window,
# so two shells never probe at once. With no go the probe runs nothing. A guest
# shell starts with the app's first window, before the harness has its pid, so
# it waits longer.
_p1_wait_go() {
  local _p1_file="$P1_OUT/\${1:-probe-go}"
  local -i _p1_n=0 _p1_max=\${P1_GO_WAIT_TENTHS:-300}
  [[ -e "$P1_OUT/guest" ]] && _p1_max=1200
  while (( _p1_n < _p1_max )) && [[ ! -e "$_p1_file" ]]; do
    _p1_relay
    /bin/sleep 0.1
    (( _p1_n += 1 ))
  done
  [[ -r "$_p1_file" ]] && print -r -- "$(<"$_p1_file")"
  return 0
}
# The verify copy's executable, written by the harness before the launch.
# Every yen web command names it as the target: a CLI that cannot name the
# copy itself (1.313 knows no YENVerify.app) would otherwise post a command
# that every running YEN acts on, the operator's own app included.
_p1_web_env() {
  [[ -r "$P1_OUT/web-target" ]] || return 1
  typeset -g _p1_web_target="$(<"$P1_OUT/web-target")"
  [[ -n $_p1_web_target ]]
}
# Every web command of the probe goes through here. A command that changes
# state first needs a status that names this copy's executable; after one
# that names anything else or nothing, no web command is sent again.
_p1_web() {
  if [[ -n $_p1_web_refused ]]; then
    print -r -- "yen web: refused by the capture gate" >&2
    return 97
  fi
  case $1 in
    open|close|reload|back|forward)
      local _p1_s
      _p1_s=$(YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH=1 YEN_WEB_TARGET_EXECUTABLE_PATH="$_p1_web_target" "$YEN_BIN_DIR/yen" web status 2>&1)
      if print -r -- "$_p1_s" | /usr/bin/grep -qxF "acknowledged_executable=$_p1_web_target"; then
        print -r -- "gate=ok $1" >> "$P1_OUT/web-gate.txt"
      else
        typeset -g _p1_web_refused=1
        print -r -- "gate=failed $1 $(print -r -- "$_p1_s" | /usr/bin/tr '\\n' ' ')" >> "$P1_OUT/web-gate.txt"
        print -r -- "yen web: refused by the capture gate" >&2
        return 97
      fi
      ;;
  esac
  YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH=1 YEN_WEB_TARGET_EXECUTABLE_PATH="$_p1_web_target" "$YEN_BIN_DIR/yen" web "$@"
}
# The probe's web sequence (_docs/15-browser.md → yen web): the split first,
# while no browser window has opened, then the window. Each answer goes to a
# file in $1 and each exit to the lines of $2.
_p1_web_sequence() {
  local o=$1 x=$2
  _p1_web reload --target split > "$o/web-reload-split-closed.txt" 2>&1
  print -r -- "yen_web_reload_split_closed_exit=$?" >> "$x"
  _p1_web back --target split > "$o/web-back-split-closed.txt" 2>&1
  print -r -- "yen_web_back_split_closed_exit=$?" >> "$x"
  _p1_web open --split > "$o/web-open-split.txt" 2>&1
  print -r -- "yen_web_open_split_exit=$?" >> "$x"
  _p1_web status > "$o/web-status-after-split.txt" 2>&1
  print -r -- "yen_web_status_after_split_exit=$?" >> "$x"
  _p1_web reload --target split > "$o/web-reload-split-open.txt" 2>&1
  print -r -- "yen_web_reload_split_open_exit=$?" >> "$x"
  _p1_web back --target split > "$o/web-back-split-open.txt" 2>&1
  print -r -- "yen_web_back_split_open_exit=$?" >> "$x"
  _p1_web forward --target split > "$o/web-forward-split-open.txt" 2>&1
  print -r -- "yen_web_forward_split_open_exit=$?" >> "$x"
  _p1_web close --target split > "$o/web-close-split.txt" 2>&1
  print -r -- "yen_web_close_split_exit=$?" >> "$x"
  _p1_web back --automatic > "$o/web-back-automatic.txt" 2>&1
  print -r -- "yen_web_back_automatic_exit=$?" >> "$x"
  _p1_web open > "$o/web-open.txt" 2>&1
  print -r -- "yen_web_open_exit=$?" >> "$x"
  _p1_web status > "$o/web-status.txt" 2>&1
  print -r -- "yen_web_status_exit=$?" >> "$x"
  _p1_web close --automatic > "$o/web-close-automatic.txt" 2>&1
  print -r -- "yen_web_close_automatic_exit=$?" >> "$x"
  _p1_web back --target window > "$o/web-back-window-closed.txt" 2>&1
  print -r -- "yen_web_back_window_closed_exit=$?" >> "$x"
}

_p1_probe() {
  [[ -e "$P1_OUT/done" ]] && return
  local _p1_go
  _p1_go=$(_p1_wait_go)
  [[ -z $_p1_go ]] && { : > "$P1_OUT/probe-skipped"; exec /bin/sleep 600; }
  _p1_web_env || { : > "$P1_OUT/web-target-missing"; exec /bin/sleep 600; }
  # Declared diagnostics (s7 run rule): each runs only its own step.
  if [[ $_p1_go == diag-p1 ]]; then
    _p1_web open --split > "$P1_OUT/diag-open-split.txt" 2>&1
    print -r -- "open_split_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-status.txt" 2>&1
    print -r -- "status_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/done"
    exec /bin/sleep 600
  fi
  if [[ $_p1_go == diag-d1 ]]; then
    _p1_web open --split > "$P1_OUT/diag-open-split-1.txt" 2>&1
    print -r -- "open_split_1_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-status-1.txt" 2>&1
    print -r -- "status_1_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/step1-done"
    [[ -n $(_p1_wait_go probe-go2) ]] || { : > "$P1_OUT/done"; exec /bin/sleep 600; }
    _p1_web open --split > "$P1_OUT/diag-open-split-2.txt" 2>&1
    print -r -- "open_split_2_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-status-2.txt" 2>&1
    print -r -- "status_2_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/done"
    exec /bin/sleep 600
  fi
  if [[ $_p1_go == diag-d3 ]]; then
    _p1_web open > "$P1_OUT/diag-d3-open.txt" 2>&1
    print -r -- "old_open_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-d3-status-open.txt" 2>&1
    print -r -- "old_status_open_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web close --automatic > "$P1_OUT/diag-d3-close.txt" 2>&1
    print -r -- "old_close_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/step1-done"
    [[ -n $(_p1_wait_go probe-go2) ]] || { : > "$P1_OUT/done"; exec /bin/sleep 600; }
    _p1_web open --split > "$P1_OUT/diag-d3-open-split-1.txt" 2>&1
    print -r -- "old_open_split_1_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-d3-status-1.txt" 2>&1
    print -r -- "old_status_1_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/step2-done"
    [[ -n $(_p1_wait_go probe-go3) ]] || { : > "$P1_OUT/done"; exec /bin/sleep 600; }
    _p1_web open --split > "$P1_OUT/diag-d3-open-split-2.txt" 2>&1
    print -r -- "old_open_split_2_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-d3-status-2.txt" 2>&1
    print -r -- "old_status_2_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/step3-done"
    [[ -n $(_p1_wait_go probe-go4) ]] || { : > "$P1_OUT/done"; exec /bin/sleep 600; }
    mkdir -p "$P1_OUT/d3"
    _p1_web_sequence "$P1_OUT/d3" "$P1_OUT/d3/exits.txt"
    : > "$P1_OUT/done"
    exec /bin/sleep 600
  fi
  if [[ $_p1_go == diag-p2 ]]; then
    : > "$P1_OUT/done"
    exec /bin/sleep 600
  fi
  if [[ $_p1_go == diag-p3 ]]; then
    _p1_web open > "$P1_OUT/diag-open.txt" 2>&1
    print -r -- "open_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-status-open.txt" 2>&1
    _p1_web close --automatic > "$P1_OUT/diag-close.txt" 2>&1
    print -r -- "close_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web open --split > "$P1_OUT/diag-open-split.txt" 2>&1
    print -r -- "open_split_exit=$?" >> "$P1_OUT/diag.txt"
    _p1_web status > "$P1_OUT/diag-status.txt" 2>&1
    print -r -- "status_exit=$?" >> "$P1_OUT/diag.txt"
    : > "$P1_OUT/done"
    exec /bin/sleep 600
  fi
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
  # Only in a guest clone, which holds no other YEN: 1.313's reload signals the
  # first process whose path holds YEN.app/Contents/MacOS/yen, which on a host
  # is the operator's own app.
  if [[ -e "$P1_OUT/guest" && -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    "$YEN_BIN_DIR/yen" reload > "$P1_OUT/reload-own.txt" 2>&1
    print -r -- "yen_reload_own_exit=$?" >> "$P1_OUT/shell.txt"
  fi
  local _nw=""
  _nw=$(zsh -l -c 'print -rn -- "\${YEN_WELCOME_SHOWN:-}"' 2>/dev/null || true)
  print -r -- "yen_welcome_nested=$_nw" >> "$P1_OUT/shell.txt"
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
    YEN_RESOURCES_DIR="$P1_OUT/fake-resources" y >/dev/null 2>&1 || true
    print -r -- "yen_y_cd_pwd=$PWD" >> "$P1_OUT/shell.txt"
  fi
  if [[ -n "$YEN_BIN_DIR" && -x "$YEN_BIN_DIR/yen" ]]; then
    # A guest run sends no web command: yen web needs python3 there.
    [[ -e "$P1_OUT/guest" ]] || _p1_web_sequence "$P1_OUT" "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" pane cwd "$P1_OUT/tree/a/b" > "$P1_OUT/pane-cwd.txt" 2>&1
    print -r -- "yen_pane_cwd_exit=$?" >> "$P1_OUT/shell.txt"
  else
    : > "$P1_OUT/web-open.txt"
    print -r -- "yen_web_open_exit=127" >> "$P1_OUT/shell.txt"
  fi
  _p1_query xtversion $'\\e[>0q' '\\'
  _p1_query da1 $'\\e[c' c
  _p1_query da2 $'\\e[>c' c
  : > "$P1_OUT/probe-env"
  _p1_wait_snapshot
  : > "$P1_OUT/done"
  # Stray keystrokes after the probe reach a sleep, never a shell.
  exec /bin/sleep 600
}
precmd_functions+=(_p1_link_lines)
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
  local n=0 max=\${P1_GO_WAIT_TENTHS:-300}
  [[ -e "$P1_OUT/guest" ]] && max=1200
  while [[ $n -lt $max && ! -e "$P1_OUT/probe-go" ]]; do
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

// The guest fixture's relay: one request, the copy's own dictionary script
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
	/** A guest clone run: the app's first window, the pane relay, no web command. */
	guest?: boolean;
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
	// A guest run opens the probe shell in the app's first window: no Apple
	// event from the harness creates one.
	const base = options.guest
		? CONFIG.replace("initial-window = false\n", "")
		: CONFIG;
	const config =
		entryShell === "bash"
			? `${base}macos-dock-drop-behavior = new-window\ncommand = direct:/bin/bash --rcfile ${bashRc}\n`
			: base;
	writeFileSync(join(home, FIXTURE_CONFIG), config);
	writeFileSync(join(zdotdir, ".zshenv"), ZSHENV);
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
	if (options.guest) {
		writeFileSync(join(out, "guest"), "");
		writeFileSync(join(out, "relay"), RELAY, { mode: 0o755 });
	}
	return { home, zdotdir, out, entryShell };
}

/** Whether the path is a fixture home this module makes: `mkdtemp` of `yp1-` under /tmp. */
export function isFixtureHome(path: string): boolean {
	return /^(?:\/private)?\/tmp\/yp1-[A-Za-z0-9]{6}$/.test(path);
}
