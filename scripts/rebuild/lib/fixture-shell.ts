// Synthetic fixture for the runtime capture: a short fixture home with a
// scratch engine config, and a zsh startup that records what the shell sees
// once shell integration has loaded. Nothing here reads the operator's files.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A Unix socket path holds at most 103 bytes, so the fixture home is short.
const FIXTURE_PARENT = "/tmp";

const CONFIG = `# Synthetic reference-capture config.
window-save-state = never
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
  # the first cells, so the link fills the top four rows from column 0.
  local kind=https _p1_row
  [[ -r "$P1_OUT/link-kind" ]] && kind=$(<"$P1_OUT/link-kind")
  print -n $'\\e[H\\e[2J'
  for _p1_row in 1 2 3 4; do
    if [[ $kind == mailto ]]; then
      print -r -- "mailto:terminal-link-fixture@yen.chat"
    else
      printf '%b' $'\\e]8;;https://yen.chat/\\ahttps://yen.chat/\\e]8;;\\a\\n'
    fi
  done
  print -r -- "$kind" > "$P1_OUT/link-lines-printed"
}
_p1_probe() {
  [[ -e "$P1_OUT/done" ]] && return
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
  local _nw=""
  _nw=$(zsh -l -c 'print -rn -- "\${YEN_WELCOME_SHOWN:-}"' 2>/dev/null || true)
  print -r -- "yen_welcome_nested=$_nw" >> "$P1_OUT/shell.txt"
  mkdir -p "$P1_OUT/stub-bin"
  print -rn -- $'#!/bin/sh\\nprintf "%s\\\\n" "$@" >> '"$P1_OUT/sudo-stub.log"$'\\nexit 0\\n' > "$P1_OUT/stub-bin/sudo"
  chmod +x "$P1_OUT/stub-bin/sudo"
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
    "$YEN_BIN_DIR/yen" web open > "$P1_OUT/web-open.txt" 2>&1
    print -r -- "yen_web_open_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web status > "$P1_OUT/web-status.txt" 2>&1
    print -r -- "yen_web_status_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web close --automatic > "$P1_OUT/web-close-before-split.txt" 2>&1
    print -r -- "yen_web_close_before_split_exit=$?" >> "$P1_OUT/shell.txt"
    /usr/bin/osascript 2>/dev/null <<'APPLESCRIPT' || true
tell application id "com.yenchat.yenverify" to activate
delay 0.4
tell application "System Events"
  if exists (first process whose bundle identifier is "com.yenchat.yenverify") then
    set frontmost of (first process whose bundle identifier is "com.yenchat.yenverify") to true
  end if
end tell
APPLESCRIPT
    sleep 0.3
    "$YEN_BIN_DIR/yen" web reload --target split > "$P1_OUT/web-reload-split-closed.txt" 2>&1
    print -r -- "yen_web_reload_split_closed_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web back --target split > "$P1_OUT/web-back-split-closed.txt" 2>&1
    print -r -- "yen_web_back_split_closed_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web open --split > "$P1_OUT/web-open-split.txt" 2>&1
    print -r -- "yen_web_open_split_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web status > "$P1_OUT/web-status-after-split.txt" 2>&1
    print -r -- "yen_web_status_after_split_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web reload --target split > "$P1_OUT/web-reload-split-open.txt" 2>&1
    print -r -- "yen_web_reload_split_open_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web back --target split > "$P1_OUT/web-back-split-open.txt" 2>&1
    print -r -- "yen_web_back_split_open_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web forward --target split > "$P1_OUT/web-forward-split-open.txt" 2>&1
    print -r -- "yen_web_forward_split_open_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web close --target split > "$P1_OUT/web-close-split.txt" 2>&1
    print -r -- "yen_web_close_split_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web back --automatic > "$P1_OUT/web-back-automatic.txt" 2>&1
    print -r -- "yen_web_back_automatic_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web close --automatic > "$P1_OUT/web-close-automatic.txt" 2>&1
    print -r -- "yen_web_close_automatic_exit=$?" >> "$P1_OUT/shell.txt"
    "$YEN_BIN_DIR/yen" web back --target window > "$P1_OUT/web-back-window-closed.txt" 2>&1
    print -r -- "yen_web_back_window_closed_exit=$?" >> "$P1_OUT/shell.txt"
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
_p1_bash_probe() {
  [[ -e "$P1_OUT/done" ]] && return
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
	writeFileSync(join(support, "config.yen"), config);
	writeFileSync(join(zdotdir, ".zshenv"), ZSHENV);
	writeFileSync(join(zdotdir, ".zshrc"), ZSHRC);
	if (entryShell === "bash") {
		writeFileSync(bashRc, BASHRC);
	}
	return { home, zdotdir, out, entryShell };
}
