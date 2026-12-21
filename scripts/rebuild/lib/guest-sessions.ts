// The guest side of the session-case runs (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest): one clone, several persistent panes,
// each in a folder of its own, and the scripts that open, ask, break, watch
// and sample them. Each function returns a script that runs inside the guest
// through `limactl shell ... /bin/sh -s` and prints `key=value` markers.
//
// Every pane shell runs the fragment of `sessionsRcFragment`: an unexported
// nonce, a counter the shell advances about once a second, a `SIGUSR1` trap
// that answers with the nonce's SHA-256, and a `SIGUSR2` trap that runs one
// command of a fixed list inside the shell. No key, mouse or clipboard event
// is ever sent: the harness signals only shells whose PID it recorded.

import { BUNDLED_CLI } from "./guest-cli";
import { paneWake } from "./guest-pane-wake";
import { APP_PATH, RUN_DIR } from "./guest-run";
import {
	APP_EXECUTABLE,
	STAGE_DIR,
	SV_CLI_WRAPPER_DIR,
	SV_DIR,
} from "./guest-survival";

export const SE_DIR = `${RUN_DIR}/se`;
/** The session directory the app uses, relative to the home (`PersistentSessions.socketDirectory`). */
export const ZMX_STATE = ".local/state/yen/zmx";
/** The longest a pane may take from its open request to its first prompt. */
export const PANE_WAIT_SECONDS = 60;
/** The longest one command may take inside a pane shell. */
export const COMMAND_WAIT_SECONDS = 25;
/** A listing that runs past this many seconds is ended and counts as hung (ESS-stale-socket-parity: 10 s). */
export const STALE_LIST_SECONDS = 10;

const LABEL = /^[a-z][a-z0-9-]{0,20}$/;
const FOLDER = /^\/[A-Za-z0-9._/-]+$/;
const DOMAIN = "com.yenchat.yen";
/** A fake home of the run, for `CFFIXED_USER_HOME`. */
const HOME_DIR = new RegExp(`^${SE_DIR}/home-[a-z-]+$`);

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

const write = (path: string, text: string, tag: string) =>
	`cat > "${path}" <<'${tag}'\n${text}\n${tag}\n`;

/** Print which bundle is installed and which recorded app runs, so each result names the app it came from. */
const IN_PLACE = `now=$(cat "${SV_DIR}/app-pid.txt")
echo "installed_sha256=$(shasum -a 256 "${APP_EXECUTABLE}" | cut -d' ' -f1)"
echo "running_pid=$([ "$(ps -o comm= -p "$now" 2> /dev/null || true)" = "${APP_EXECUTABLE}" ] && echo "$now" || echo none)"`;

/** The commands a pane shell runs on `SIGUSR2`; any other name is ignored. */
export const PANE_COMMANDS = [
	"info",
	"write",
	"wipe",
	"screen",
	"cd",
	"script",
	"exit",
] as const;
export type PaneCommand = (typeof PANE_COMMANDS)[number];

/**
 * The zsh fragment appended to the pane's `.zshrc`. Its precmd function runs
 * once per shell and keeps the shell's files in `<dir>/p/<pid>/`: `set.txt`
 * (`<nonce sha256> <pid> <ZMX_SESSION or none> <parameter type>`),
 * `counter.txt`, `answers.txt`, `info.txt`, `env.txt` and, per command,
 * `done.txt` with the command's sequence number and exit status.
 *
 * A trap counts and wakes the line editor (`paneWake`): `SIGUSR1` asks for
 * the digest and `SIGUSR2` for the command in `cmd.txt`. Every write and
 * every child process comes from the line editor, never from a signal
 * handler: `_yen_se_work` runs from the wake as soon as the line editor
 * polls, and `_yen_se_beat`, which `sched` runs once a second, writes the
 * counter and does the same work. A trap that writes through stdio or forks
 * can wedge the shell when it lands inside another trap's write. So the shell
 * counts, answers and runs commands only while it waits at its prompt; a
 * signal sent while a foreground command runs is answered once the prompt
 * returns. Each harness step that reads the counter, asks for the digest or
 * runs a command relies on that: it waits for an answer, and the pane is at
 * its prompt.
 */
export function sessionsRcFragment(dir = SE_DIR): string {
	need(FOLDER.test(dir), "folder");
	const wake = paneWake("se", "$_yen_se_dir/wake");
	return `_yen_se_info() {
  local f="$_yen_se_dir/info.txt"
  {
    print -r -- "pwd=$(builtin pwd -P)"
    print -r -- "session=\${ZMX_SESSION:-none}"
    print -r -- "surface=\${YEN_SURFACE_ID:-none}"
    print -r -- "marker=\${+YEN_PERSISTENT_SESSION}\${+YEN_PERSISTENT_SESSION_ZMX}"
    print -r -- "mode=\${ZMX_DIR_MODE:-none}"
    print -r -- "login=$([[ -o login ]] && print 1 || print 0)"
    print -r -- "interactive=$([[ -o interactive ]] && print 1 || print 0)"
    print -r -- "dash=$([[ $ZSH_ARGZERO == -* ]] && print 1 || print 0)"
    print -r -- "tty=$TTY"
    print -r -- "size=$(stty size < /dev/tty)"
    print -r -- "at=$EPOCHREALTIME"
  } > "$f.new" && command mv "$f.new" "$f"
}
_yen_se_start() {
  precmd_functions=(\${precmd_functions:#_yen_se_start})
  zmodload zsh/datetime zsh/system zsh/sched || return
  typeset -g _yen_se_dir="${dir}/p/$sysparams[pid]"
  command mkdir -p "$_yen_se_dir"
  local raw d
  raw=$(/usr/bin/od -An -N16 -tx1 /dev/urandom)
  typeset -g _yen_se_nonce=\${raw//[^0-9a-f]/}
  d=$(print -rn -- "$_yen_se_nonce" | /usr/bin/shasum -a 256)
  typeset -g _yen_se_digest=\${d%% *}
  typeset -gi _yen_se_n=0 _yen_se_asked=0 _yen_se_said=0 _yen_se_cmds=0 _yen_se_ran=0 _yen_se_pend=1 _yen_se_wake=-1
  /usr/bin/perl "${dir}/env.pl" > "$_yen_se_dir/env.txt"
  _yen_se_info
${wake.setup}  TRAPUSR1() { (( ++_yen_se_asked )); _yen_se_nudge; return 0; }
  TRAPUSR2() { (( ++_yen_se_cmds )); _yen_se_nudge; return 0; }
  sched +1 _yen_se_beat
  print -r -- "$_yen_se_digest $sysparams[pid] \${ZMX_SESSION:-none} \${parameters[_yen_se_nonce]}" > "$_yen_se_dir/set.new" && command mv "$_yen_se_dir/set.new" "$_yen_se_dir/set.txt"
}
_yen_se_command() {
  setopt localoptions no_monitor
  local seq name arg rc=0
  read -r seq name arg < "$_yen_se_dir/cmd.txt" || return 0
  zle && zle -I
  case "$name" in
    info) _yen_se_info; rc=$? ;;
    write) command cat "${dir}/fixture.txt" > /dev/tty; rc=$? ;;
    wipe) printf '\\033[H\\033[2J\\033[3J' > /dev/tty; rc=$? ;;
    screen) /usr/bin/perl "${dir}/screen.pl" "$_yen_se_dir/screen.txt"; rc=$? ;;
    cd) builtin cd -q "${dir}/work/$arg" && _yen_se_info; rc=$? ;;
    script) /usr/bin/perl -e 'alarm 15; exec @ARGV' /usr/bin/osascript "${dir}/$arg.applescript" > "$_yen_se_dir/script.txt" 2> "$_yen_se_dir/script-err.txt" < /dev/null; rc=$? ;;
    exit) print -r -- "$seq 0" > "$_yen_se_dir/done.txt"; exit 0 ;;
    *) rc=127 ;;
  esac
  print -r -- "$seq $rc" > "$_yen_se_dir/done.txt"
}
_yen_se_beat() {
  sched +1 _yen_se_beat
  (( ++_yen_se_n ))
  print -r -- "$_yen_se_n $EPOCHREALTIME" >> "$_yen_se_dir/counter.txt"
  _yen_se_work
}
${wake.functions}_yen_se_work() {
  while (( _yen_se_said < _yen_se_asked )); do
    (( ++_yen_se_said ))
    print -r -- "$_yen_se_digest $sysparams[pid] $EPOCHREALTIME" >> "$_yen_se_dir/answers.txt"
  done
  if (( _yen_se_ran < _yen_se_cmds )); then
    _yen_se_ran=$_yen_se_cmds
    _yen_se_command
  fi
  return 0
}
typeset -ga precmd_functions
precmd_functions+=(_yen_se_start)
`;
}

/**
 * Print one `<name> <digest>` line per environment variable. The digest is
 * of the value with the home, the user, the per-user temporary folder and
 * every UUID replaced, so equal values of two clones compare and no private
 * name is behind a digest. A variable of the SSH connection or of a socket
 * path gets `-` in place of a digest.
 */
export const ENV_PL = String.raw`use strict; use warnings; use Digest::SHA qw(sha256_hex);
my $home = $ENV{HOME} // ""; my $user = (getpwuid($<))[0]; my $tmp = $ENV{TMPDIR} // "";
for my $n (sort keys %ENV) {
  next unless $n =~ /^[A-Za-z_][A-Za-z0-9_]*$/;
  my $v = $ENV{$n};
  if ($n =~ /^SSH_/) { print "$n -\n"; next; }
  $v =~ s/\Q$tmp\E/<tmp>/g if $tmp ne "";
  $v =~ s/\Q$home\E/<home>/g if $home ne "";
  $v =~ s/\b\Q$user\E\b/<user>/g;
  $v =~ s/[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}/<uuid>/g;
  print "$n ", sha256_hex($v), "\n";
}`;

/**
 * A full-screen program: it takes the tty out of canonical mode and echo,
 * enters the alternate screen, draws, asks whether mode 1049 is set and asks
 * XTVERSION, leaves the alternate screen, restores the tty and writes the
 * replies as hex, or `none`.
 */
export const SCREEN_PL = String.raw`use strict; use warnings; use POSIX ();
my ($out) = @ARGV;
open(my $t, "+<", "/dev/tty") or die "no tty\n";
my $fd = fileno($t);
my $tio = POSIX::Termios->new; $tio->getattr($fd);
my $l = $tio->getlflag;
my ($min, $time) = ($tio->getcc(POSIX::VMIN()), $tio->getcc(POSIX::VTIME()));
$tio->setlflag($l & ~(POSIX::ECHO() | POSIX::ICANON() | POSIX::ISIG() | POSIX::IEXTEN()));
$tio->setcc(POSIX::VMIN(), 0); $tio->setcc(POSIX::VTIME(), 0);
$tio->setattr($fd, POSIX::TCSANOW());
sub ask {
  my ($query, $wait) = @_; my $b = "";
  syswrite($t, $query) if $query ne "";
  while (length($b) < 512) {
    my $r = ""; vec($r, $fd, 1) = 1;
    last unless select($r, undef, undef, $wait) > 0;
    last unless sysread($t, my $x, 256);
    $b .= $x; $wait = 0.3;
  }
  return $b eq "" ? "none" : unpack("H*", $b);
}
ask("", 0.2);
syswrite($t, "\e[?1049h\e[2J\e[HYEN session case\r\n" . ("~\r\n" x 10));
my $alt = ask("\e[?1049\$p", 2);
my $version = ask("\e[>q", 2);
syswrite($t, "\e[?1049l");
$tio->setlflag($l); $tio->setcc(POSIX::VMIN(), $min); $tio->setcc(POSIX::VTIME(), $time);
$tio->setattr($fd, POSIX::TCSANOW());
open(my $f, ">", "$out.new") or die; print $f "alt=$alt\nxtversion=$version\n"; close $f;
rename("$out.new", $out);`;

/**
 * Watch the process table and print one line per change:
 * `<seconds after the first launch> <label> daemon=<0|1> client=<n>` for each
 * recorded session, where a client is a zmx other than the daemon that
 * attaches the session under the app, and `<t> app <0|1>`, between a
 * `begin <t>` and an `end <t>` line. In `kill` mode it
 * ends the recorded app with SIGKILL as soon as `at` sessions have a client
 * and at least one has none, and prints `killed <t> <with a client> <of>`.
 * Arguments: sessions file, app pid, first-launch epoch, seconds, pause,
 * mode (`watch`, `all` to stop once every live session has a client, `kill`)
 * and `at`.
 */
export const WATCH_PL = String.raw`use strict; use warnings; use Time::HiRes qw(time sleep); $| = 1;
my ($list, $app, $t0, $seconds, $pause, $mode, $at) = @ARGV;
my (@s, %last); my $lastapp = "";
open(my $f, "<", $list) or die "no sessions\n";
while (<$f>) { my ($label, $uuid, $shell, $daemon) = split; push @s, [$label, $uuid, $daemon]; }
die "no sessions\n" unless @s;
my $end = time + $seconds;
printf "begin %.2f\n", time - $t0;
while (time < $end) {
  my (%pp, %a);
  open(my $p, "-|", "/bin/ps", "-axww", "-o", "pid=,ppid=,args=") or die "no ps\n";
  while (<$p>) { next unless /^\s*(\d+)\s+(\d+)\s+(.*)$/; $pp{$1} = $2; $a{$1} = $3; }
  close $p;
  my $t = sprintf("%.2f", time - $t0);
  my $alive = exists $pp{$app} ? 1 : 0;
  if ($lastapp ne $alive) { print "$t app $alive\n"; $lastapp = $alive; }
  my ($with, $live) = (0, 0);
  for my $s (@s) {
    my ($label, $uuid, $daemon) = @$s; my $n = 0;
    for my $pid (keys %a) {
      next if $pid == $daemon;
      next unless $a{$pid} =~ m{^\S*zmx(-[0-9a-f]{16})?\s(.*\s)?attach\s+\Q$uuid\E(\s|$)};
      my $q = $pid; my $under = 0;
      for (1 .. 12) { last unless defined $q && $q > 1; if ($q == $app) { $under = 1; last; } $q = $pp{$q}; }
      $n++ if $under;
    }
    my $d = exists $pp{$daemon} ? 1 : 0;
    $live += $d; $with++ if $d && $n;
    my $now = "daemon=$d client=$n";
    if (($last{$label} // "") ne $now) { print "$t $label $now\n"; $last{$label} = $now; }
  }
  if ($mode eq "kill" && $alive && $with >= $at && $with < $live) {
    kill "KILL", $app; printf "killed %.2f %d %d\n", time - $t0, $with, $live; last;
  }
  last if $mode eq "all" && $live > 0 && $with == $live;
  last if $mode ne "watch" && !$alive;
  sleep $pause;
}
printf "end %.2f\n", time - $t0;`;

/** The folders each pane opens in, the programs, the fixture text and the placeholder `set.txt` the shared end script reads. */
export function sessionToolsScript(labels: string[], fixture: string): string {
	for (const l of labels) need(LABEL.test(l), "label");
	need(/^[\x20-\x7e\n]+$/.test(fixture), "fixture");
	return `set -e
mkdir -p "${SE_DIR}/p" "${SV_DIR}"
${labels.map((l) => `mkdir -p "${SE_DIR}/work/${l}"`).join("\n")}
${write(`${SE_DIR}/env.pl`, ENV_PL, "YEN_PL")}
${write(`${SE_DIR}/screen.pl`, SCREEN_PL, "YEN_PL")}
${write(`${SE_DIR}/watch.pl`, WATCH_PL, "YEN_PL")}
${write(`${SE_DIR}/fixture.txt`, fixture, "YEN_FIXTURE")}
echo "none 0 none none" > "${SV_DIR}/set.txt"
echo "fixture_sha256=$(shasum -a 256 "${SE_DIR}/fixture.txt" | cut -d' ' -f1)"
echo "marker=se-tools"
`;
}

const PREF_KEYS = {
	interval: "com.yenchat.yen.persistentSessionReaperIntervalSeconds",
	grace: "com.yenchat.yen.persistentSessionOrphanGraceSeconds",
} as const;

/**
 * Prepare the home: the CLI wrapper that keeps the first-prompt detect on the
 * checkout's CLI, the config lines, the reaper's preference keys and the
 * fragment in `.zshrc`.
 */
export function sessionHomeScript(
	config: string[],
	prefs: { interval?: number | undefined; grace?: number | undefined },
): string {
	for (const line of config)
		need(/^[a-z-]+ = [A-Za-z0-9:/._-]+$/.test(line), "config line");
	const set = (["interval", "grace"] as const).map((k) => {
		const v = prefs[k];
		if (v === undefined) return `echo "pref_${k}=unset"`;
		need(Number.isInteger(v) && v > 0 && v < 100_000, "preference");
		return `defaults write ${DOMAIN} ${PREF_KEYS[k]} -float ${v}
echo "pref_${k}=$(defaults read ${DOMAIN} ${PREF_KEYS[k]})"`;
	});
	return `set -e
test -x "${RUN_DIR}/cli/yen-cli/bin/yen"
mkdir -p "${SV_CLI_WRAPPER_DIR}"
cat > "${SV_CLI_WRAPPER_DIR}/yen" <<'YEN_WRAP'
#!/bin/sh
exec "${RUN_DIR}/cli/yen-cli/bin/yen" "$@"
YEN_WRAP
chmod 755 "${SV_CLI_WRAPPER_DIR}/yen"
C="$HOME/Library/Application Support/${DOMAIN}"
mkdir -p "$C"
${config.map((l) => `printf '%s\\n' '${l}' >> "$C/config.yen"`).join("\n")}
echo "config_lines=${config.length}"
${set.join("\n")}
cat >> "$HOME/.zshrc" <<'YEN_RC'
export YEN_BIN_DIR="${SV_CLI_WRAPPER_DIR}"
${sessionsRcFragment()}YEN_RC
echo "marker=se-home"
`;
}

/**
 * Launch the installed app by path, with a folder to open or none, and with
 * environment variables through `open --env`. No YEN process may run before.
 */
export function launchSessionsScript(
	index: number,
	folder: string | null,
	env: Record<string, string> = {},
): string {
	need(Number.isInteger(index) && index >= 1 && index <= 99, "launch index");
	if (folder !== null) need(LABEL.test(folder), "folder");
	const flags = Object.entries(env).map(([k, v]) => {
		need(
			/^[A-Z_]+$/.test(k) && (/^[A-Za-z0-9._-]+$/.test(v) || HOME_DIR.test(v)),
			"variable",
		);
		return `--env ${k}=${v}`;
	});
	const what = folder === null ? "" : ` "${SE_DIR}/work/${folder}"`;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_before=yes"; exit 1; fi
test -f "${SV_DIR}/t0.txt" || date +%s > "${SV_DIR}/t0.txt"
open ${flags.join(" ")} -a "${APP_PATH}"${what}
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
test -n "$pid"
test "$(ps -o comm= -p "$pid")" = "${APP_EXECUTABLE}"
echo "$pid" > "${SV_DIR}/app-pid.txt"
echo "app_pid=$pid"
echo "launched_t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $(cat "${SV_DIR}/t0.txt")")"
echo "marker=se-launch-${index}"
`;
}

/** Find the shell whose first folder is `work/<label>` and that finished the fragment. */
const FIND_SHELL = `find_shell() {
  for d in "${SE_DIR}"/p/*; do
    [ -f "$d/set.txt" ] && [ -f "$d/counter.txt" ] || continue
    if grep -qx "pwd=${SE_DIR}/work/$1" "$d/info.txt" && kill -0 "\${d##*/}" 2> /dev/null; then echo "\${d##*/}"; return; fi
  done
}`;

/**
 * Open a pane in `work/<label>` through LaunchServices unless the launch did,
 * wait for its shell's first prompt and two counts, and add the session to
 * `sessions.txt` (`<label> <uuid> <shell pid> <daemon pid>`).
 */
export function openPaneScript(label: string, request: boolean): string {
	need(LABEL.test(label), "label");
	return `set -e
${FIND_SHELL}
${request ? `open -a "${APP_PATH}" "${SE_DIR}/work/${label}"` : ":"}
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt ${PANE_WAIT_SECONDS * 4} ]; do pid=$(find_shell ${label}); [ -n "$pid" ] || sleep 0.25; i=$((i+1)); done
echo "pane_found=$([ -n "$pid" ] && echo yes || echo no)"
if [ -n "$pid" ]; then
  while [ "$(wc -l < "${SE_DIR}/p/$pid/counter.txt")" -lt 2 ]; do sleep 0.25; done
  read digest spid session ntype < "${SE_DIR}/p/$pid/set.txt"
  daemon=$(ps -o ppid= -p "$pid" | tr -d ' ')
  echo "set_digest=$digest"
  echo "set_pid=$spid"
  echo "set_session=$session"
  echo "nonce_type=$ntype"
  echo "daemon_pid=$daemon"
  echo "${label} $session $pid $daemon" >> "${SE_DIR}/sessions.txt"
fi
echo "marker=se-open-${label}"
`;
}

/** Read the recorded line of one session into `uuid`, `shell` and `daemon`. */
const lineOf = (label: string) =>
	`uuid=$(awk '$1=="${label}"{print $2}' "${SE_DIR}/sessions.txt"); shell=$(awk '$1=="${label}"{print $3}' "${SE_DIR}/sessions.txt"); daemon=$(awk '$1=="${label}"{print $4}' "${SE_DIR}/sessions.txt")
test -n "$uuid" && test -n "$shell" && test -n "$daemon"`;

/** A check that the recorded shell still is a zsh that ran the fragment. */
const IS_SHELL = `is_shell() { case "$(ps -o comm= -p "$1" 2> /dev/null)" in -*zsh|*/zsh|zsh) test -f "${SE_DIR}/p/$1/set.txt" ;; *) return 1 ;; esac; }`;

/**
 * Run one command of the fixed list inside the recorded shell of a session
 * through `SIGUSR2`, and wait until the shell wrote the command's number.
 */
export function askScript(
	label: string,
	command: PaneCommand,
	tag: string,
	arg = "",
): string {
	need(LABEL.test(label), "label");
	need(PANE_COMMANDS.includes(command), "command");
	need(LABEL.test(tag), "tag");
	need(arg === "" || LABEL.test(arg), "argument");
	const file = { info: "info", cd: "info", screen: "screen" } as Record<
		string,
		string
	>;
	const print = file[command]
		? `sed 's/^/out_/' "$D/${file[command]}.txt"`
		: command === "script" && arg.startsWith("names-")
			? NAMES_PRINT
			: command === "script"
				? `awk '{ printf "line_%d=%s\\n", NR, $0 }' "$D/script.txt"`
				: ":";
	return `set -e
${IS_SHELL}
${lineOf(label)}
${IN_PLACE}
D="${SE_DIR}/p/$shell"
if is_shell "$shell"; then
  seq=$(perl -MTime::HiRes=time -e 'printf "%d", time * 1000')
  /bin/rm -f "$D/screen.txt"
  echo "$seq ${command} ${arg}" > "$D/cmd.txt"
  kill -USR2 "$shell"
  i=0
  done_seq() { cut -d' ' -f1 "$D/done.txt" 2> /dev/null || true; }
  while [ "$(done_seq)" != "$seq" ] && [ $i -lt ${COMMAND_WAIT_SECONDS * 10} ]; do sleep 0.1; i=$((i+1)); done
  if [ "$(done_seq)" = "$seq" ]; then
    echo "asked=yes"
    echo "exit=$(cut -d' ' -f2 "$D/done.txt")"
    ${print}
  else echo "asked=timeout"; fi
else echo "asked=no-shell"; fi
echo "marker=se-ask-${tag}"
`;
}

/**
 * Sample every recorded session from one process table: the facts of
 * `facts.pl` (39), the trap's answer, the counter's last line, and the state
 * of the socket and of the records beside it. Each marker starts with the
 * session's label.
 */
export function sampleSessionsScript(tag: string, ask = true): string {
	need(LABEL.test(tag), "tag");
	return `set -e
${IS_SHELL}
t0=$(cat "${SV_DIR}/t0.txt")
app=$(cat "${SV_DIR}/app-pid.txt")
Z="$HOME/${ZMX_STATE}"
ps -axww -o pid=,ppid=,lstart=,args= > "${SE_DIR}/ps-${tag}.txt"
echo "sample_t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $t0")"
echo "app_pid=$app"
${IN_PLACE}
perl "${SV_DIR}/facts.pl" "${SE_DIR}/ps-${tag}.txt" "$app" 0 0 none "$t0" | grep '^app_start='
if [ "$(ps -o comm= -p "$app" 2> /dev/null || true)" = "${APP_EXECUTABLE}" ]; then
  echo "app_alive=yes"
  echo "app_exe_sha256=$(shasum -a 256 "${APP_EXECUTABLE}" | cut -d' ' -f1)"
else echo "app_alive=no"; echo "app_exe_sha256=none"; fi
state() {
  if [ -L "$1" ]; then echo link
  elif [ -S "$1" ]; then echo socket
  elif [ ! -e "$1" ]; then echo absent
  elif [ ! -r "$1" ]; then echo unreadable
  else echo file; fi
}
while read -r label uuid shell daemon; do
  perl "${SV_DIR}/facts.pl" "${SE_DIR}/ps-${tag}.txt" "$app" "$shell" "$daemon" "$uuid" "$t0" | grep -v -e '^END$' -e '^app_' | sed "s/^/$label./"
  echo "$label.socket=$(state "$Z/$uuid")"
  echo "$label.rec_zmx=$(state "$Z/$uuid.zmx")"
  echo "$label.rec_owner=$(state "$Z/$uuid.owner")"
  echo "$label.rec_tty=$(state "$Z/$uuid.tty")"
  echo "$label.zmx_copy=$(basename -- "$(head -1 "$Z/$uuid.zmx" 2> /dev/null || true)" | grep -Ex 'zmx-[0-9a-f]{16}' || echo none)"
  echo "$label.owner_id=$(sed -n 1p "$Z/$uuid.owner" 2> /dev/null | grep -x '${DOMAIN}' || echo none)"
  echo "$label.owner_path=$(sed -n 2p "$Z/$uuid.owner" 2> /dev/null | grep -x '${APP_PATH}' || echo none)"
  echo "$label.owner_pid=$(sed -n 3p "$Z/$uuid.owner" 2> /dev/null | grep -Ex '[0-9]+' || echo none)"
  echo "$label.tty_path=$(cat "$Z/$uuid.tty" 2> /dev/null | grep -Ex '/dev/tty[a-z0-9]+' || echo none)"
  A="${SE_DIR}/p/$shell/answers.txt"
  if ${ask ? 'is_shell "$shell"' : "false"}; then
    n0=$( [ -f "$A" ] && wc -l < "$A" || echo 0 )
    kill -USR1 "$shell"
    i=0
    while [ "$( [ -f "$A" ] && wc -l < "$A" || echo 0 )" -le "$n0" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
    if [ "$(wc -l < "$A")" -gt "$n0" ]; then
      tail -1 "$A" | awk -v l="$label" -v t0="$t0" '{ printf "%s.trap_answered=yes\\n%s.trap_digest=%s\\n%s.trap_pid=%s\\n%s.trap_t=%.2f\\n", l, l, $1, l, $2, l, $3 - t0 }'
    else echo "$label.trap_answered=no"; fi
  else echo "$label.trap_answered=no"; fi
  tail -1 "${SE_DIR}/p/$shell/counter.txt" | awk -v l="$label" -v t0="$t0" '{ printf "%s.counter_last=%d|%.2f\\n", l, $1, $2 - t0 }'
  echo "$label.now_t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $t0")"
done < "${SE_DIR}/sessions.txt"
echo "dir_mode=$(stat -f %Lp "$Z" 2> /dev/null || echo none)"
echo "logs_mode=$(stat -f %Lp "$Z/logs" 2> /dev/null || echo none)"
echo "bin_mode=$(stat -f %Lp "$Z/bin" 2> /dev/null || echo none)"
echo "sockets=$(find "$Z" -maxdepth 1 -type s 2> /dev/null | wc -l | tr -d ' ')"
echo "crash_ips=$(find "$HOME/Library/Logs/DiagnosticReports" /Library/Logs/DiagnosticReports -iname 'yen*.ips' 2> /dev/null | wc -l | tr -d ' ')"
echo "crash_yencrash=$(find "$HOME/.local/state/yen/crash" -name '*.yencrash' 2> /dev/null | wc -l | tr -d ' ')"
echo "marker=se-sample-${tag}"
`;
}

/** A digest-shaped copy under `bin/` that no build made: the reaper deletes it unless a record names it. */
export const UNNAMED_COPY = "zmx-ffffffffffffffff";

/** The faults a session's state gets while no app runs. */
export const FAULTS = [
	"missing-record",
	"unreadable-record",
	"malformed-record",
	"stale-socket",
	"other-owner",
	"aged-records",
	"locked-owner",
	"own-owner",
	"unnamed-copy",
	"named-copy",
	"missing-copy",
] as const;
export type Fault = (typeof FAULTS)[number];

const FAULT_SH: Record<Fault, string> = {
	"missing-record": `/bin/rm "$Z/$uuid.zmx"
echo "fault_state=$([ -e "$Z/$uuid.zmx" ] && echo present || echo absent)"`,
	"unreadable-record": `chmod 000 "$Z/$uuid.zmx"
echo "fault_state=$([ -r "$Z/$uuid.zmx" ] && echo readable || echo unreadable)"`,
	"malformed-record": `printf 'not a client path\\n' > "$Z/$uuid.zmx"
echo "fault_state=$(head -1 "$Z/$uuid.zmx" | grep -q '^/' && echo path || echo malformed)"`,
	"stale-socket": `case "$(basename -- "$(ps -o comm= -p "$daemon")")" in zmx|zmx-????????????????) ;; *) exit 1 ;; esac
test "$(ps -o ppid= -p "$shell" | tr -d ' ')" = "$daemon"
kill -KILL "$daemon"
i=0
while kill -0 "$daemon" 2> /dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
echo "fault_state=$(kill -0 "$daemon" 2> /dev/null && echo alive || { [ -S "$Z/$uuid" ] && echo stale || echo no-socket; })"`,
	"other-owner": `printf '%s\\n%s\\n%s\\n' ${DOMAIN} "${SE_DIR}/Other.app" 1 > "$Z/$uuid.owner"
echo "fault_state=other"`,
	"aged-records": `for s in zmx owner tty; do [ -e "$Z/$uuid.$s" ] && touch -t "$(date -v-30M +%Y%m%d%H%M)" "$Z/$uuid.$s" || true; done
echo "fault_state=aged"`,
	// This copy's bundle and a process that is not running it: an orphan this copy was showing.
	"own-owner": `printf '%s\\n%s\\n%s\\n' ${DOMAIN} "${APP_PATH}" 1 > "$Z/$uuid.owner"
echo "fault_state=own"`,
	// A copy of the session's copy under a name no record holds.
	"unnamed-copy": `C=$(head -1 "$Z/$uuid.zmx")
case "$C" in "$Z/bin/zmx-"????????????????) ;; *) exit 1 ;; esac
cp "$C" "$Z/bin/${UNNAMED_COPY}"
echo "fault_state=$([ -x "$Z/bin/${UNNAMED_COPY}" ] && echo unnamed || echo absent)"`,
	// The same copy, named by this session's record.
	"named-copy": `C=$(head -1 "$Z/$uuid.zmx")
case "$C" in "$Z/bin/zmx-"????????????????) ;; *) exit 1 ;; esac
cp "$C" "$Z/bin/${UNNAMED_COPY}"
printf '%s\\n' "$Z/bin/${UNNAMED_COPY}" > "$Z/$uuid.zmx"
echo "fault_state=$([ -x "$Z/bin/${UNNAMED_COPY}" ] && echo named || echo absent)"`,
	// The copy the session's record names, removed.
	"missing-copy": `C=$(head -1 "$Z/$uuid.zmx")
case "$C" in "$Z/bin/zmx-"????????????????) ;; *) exit 1 ;; esac
/bin/rm "$C"
echo "fault_state=$([ -e "$C" ] && echo present || echo missing)"`,
	"locked-owner": `chflags uchg "$Z/$uuid.owner"
echo "fault_state=$(ls -lO "$Z/$uuid.owner" | grep -q uchg && echo locked || echo open)"`,
};

/** Put one fault into the state of one recorded session of this clone. */
export function faultScript(label: string, fault: Fault): string {
	need(LABEL.test(label), "label");
	need(FAULTS.includes(fault), "fault");
	return `set -e
${lineOf(label)}
Z="$HOME/${ZMX_STATE}"
${FAULT_SH[fault]}
echo "marker=se-fault-${label}"
`;
}

export type WatchMode = "watch" | "all" | "kill";

/** Run `watch.pl` against the recorded app and sessions; the lines come back as `w_<n>` markers. */
export function watchScript(
	tag: string,
	seconds: number,
	mode: WatchMode,
	at = 1,
): string {
	need(LABEL.test(tag), "tag");
	need(
		Number.isInteger(seconds) && seconds > 0 && seconds <= 900,
		"watch length",
	);
	need(Number.isInteger(at) && at >= 1 && at <= 20, "client count");
	return `set -e
${IN_PLACE}
app=$(cat "${SV_DIR}/app-pid.txt")
${mode === "kill" ? `test "$(ps -o comm= -p "$app")" = "${APP_EXECUTABLE}"` : ":"}
perl "${SE_DIR}/watch.pl" "${SE_DIR}/sessions.txt" "$app" "$(cat "${SV_DIR}/t0.txt")" ${seconds} ${mode === "kill" ? "0.02" : "0.5"} ${mode} ${at} > "${SE_DIR}/watch-${tag}.txt"
awk '{ printf "w_%d=%s\\n", NR, $0 } END { printf "w_count=%d\\n", NR }' "${SE_DIR}/watch-${tag}.txt"
echo "marker=se-watch-${tag}"
`;
}

/** Write each session's daemon-held text to `history-<tag>-<label>.txt` with the session's own zmx copy, or the current copy where no record names one. */
export function historyScript(label: string, tag: string): string {
	need(LABEL.test(label), "label");
	need(LABEL.test(tag), "tag");
	return `set -e
${lineOf(label)}
${IN_PLACE}
Z="$HOME/${ZMX_STATE}"
B=$(head -1 "$Z/$uuid.zmx" 2> /dev/null || true)
echo "history_client=$(basename -- "$B" | grep -Ex 'zmx-[0-9a-f]{16}' || echo none)"
F="${SE_DIR}/history-${tag}-${label}.txt"
if [ -x "$B" ] && [ -S "$Z/$uuid" ] && kill -0 "$daemon" 2> /dev/null; then
  { rc=0; env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" history "$uuid" 2> /dev/null < /dev/null || rc=$?; echo "$rc" > "$F.exit"; } | cat > "$F"
  echo "asked=yes"
  echo "exit=$(cat "$F.exit")"
else : > "$F"; echo "asked=no-session"; fi
echo "history_bytes=$(stat -f %z "$F")"
echo "marker=se-history-${tag}-${label}"
`;
}

/** The session-case folder and the app's unified-log lines, as a gzipped tar on standard output, for local scratch only. */
export function collectSessionsScript(): string {
	return `set -e
test -f "${SV_DIR}/t0.txt" || date +%s > "${SV_DIR}/t0.txt"
log show --style syslog --info --start "$(date -r "$(cat "${SV_DIR}/t0.txt")" "+%Y-%m-%d %H:%M:%S")" --predicate 'process == "yen" OR subsystem BEGINSWITH "com.yenchat"' > "${SE_DIR}/app-log.txt" 2> /dev/null || true
cp "${SV_DIR}/t0.txt" "${SE_DIR}/t0.txt"
cp -R "$HOME/${ZMX_STATE}/logs" "${SE_DIR}/zmx-logs" 2> /dev/null || true
tar -czf - -C "${RUN_DIR}" se
`;
}

// ---- the AppleScript of a pane ----

const UUID_RE = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;

const tell = (body: string) => `with timeout of 12 seconds
tell application "${APP_PATH}"
${body}
end tell
end timeout`;

/** One line per window: `tab <pane id> ... tab <pane id> ...`. */
const LAYOUT_BODY = `set out to ""
repeat with w in windows
repeat with t in tabs of w
set out to out & "tab "
repeat with s in terminals of t
set out to out & (id of s) & " "
end repeat
end repeat
set out to out & linefeed
end repeat
return out`;
const LAYOUT = tell(LAYOUT_BODY);

/** The program of the explicit-command pane: it says who it is and stays. */
const EPHEMERAL_SH = `echo "$$ \${ZMX_SESSION:-none} \${YEN_SURFACE_ID:-none}" > "${SE_DIR}/ephemeral.txt"
while :; do sleep 1; done`;

/** Write the AppleScript that lists the app's panes and the explicit command's program. */
export function scriptFilesScript(): string {
	return `set -e
${write(`${SE_DIR}/layout.applescript`, LAYOUT, "YEN_AS")}
${write(`${SE_DIR}/ephemeral.sh`, EPHEMERAL_SH, "YEN_SH")}
echo "marker=se-scripts"
`;
}

// ---- the window names, read from a pane ----

/**
 * The names of the app's windows through its own scripting dictionary: one
 * `ae_window=<n>|<pane ids>|<name>` line per window of `windows`, then
 * `ae_count`. The dictionary lists the terminal windows only
 * (`scriptWindows`), so the Configuration Errors window may never appear here.
 * A refused or timed-out event comes back as `ae=error <number>`, a value.
 */
export const NAMES_AE_SCRIPT = `try
${tell(`set out to "ae=ok" & linefeed
set n to 0
repeat with w in windows
set n to n + 1
set ids to ""
repeat with s in terminals of w
set ids to ids & (id of s) & " "
end repeat
set out to out & "ae_window=" & n & "|" & ids & "|" & (name of w) & linefeed
end repeat
return out & "ae_count=" & n & linefeed`)}
on error m number e
return "ae=error " & e & linefeed
end try`;

/**
 * The window server's list of the recorded app's windows, read by JavaScript
 * in the pane with no Apple event: `CGWindowListCopyWindowInfo` gives each
 * window's level, whether it is on screen, its size and, only where macOS
 * allows the reader to see it, its title. `CGPreflightScreenCaptureAccess` and
 * `AXIsProcessTrusted` only read whether the pane's app holds those grants;
 * neither asks a person.
 */
export const NAMES_JS = `ObjC.import('CoreGraphics');
ObjC.import('Foundation');
function run() {
  var nl = String.fromCharCode(10);
  var out = '';
  var pid = -1;
  try {
    pid = parseInt(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError('${SV_DIR}/app-pid.txt', $.NSUTF8StringEncoding, null)), 10);
  } catch (e) {}
  out += 'cg_pid=' + pid + nl;
  var screen = 'unknown';
  try {
    ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
    screen = $.CGPreflightScreenCaptureAccess() ? 'yes' : 'no';
  } catch (e) { screen = 'error'; }
  out += 'cg_screen=' + screen + nl;
  var ax = 'unknown';
  try {
    ObjC.import('ApplicationServices');
    ax = $.AXIsProcessTrusted() ? 'yes' : 'no';
  } catch (e) { ax = 'error'; }
  out += 'cg_ax=' + ax + nl;
  try {
    var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0))) || [];
    var mine = list.filter(function (w) { return w.kCGWindowOwnerPID === pid; });
    out += 'cg=ok' + nl + 'cg_count=' + mine.length + nl;
    mine.forEach(function (w) {
      var b = w.kCGWindowBounds || {};
      var name = w.kCGWindowName === undefined || w.kCGWindowName === null ? '-' : '=' + String(w.kCGWindowName).replace(/[\\r\\n]/g, ' ');
      out += 'cg_window=' + w.kCGWindowLayer + '|' + (w.kCGWindowIsOnscreen ? 1 : 0) + '|' + Math.round(b.Width || 0) + 'x' + Math.round(b.Height || 0) + '|' + name + nl;
    });
  } catch (e) { out += 'cg=error' + nl; }
  return out;
}`;

/** The AppleScript a pane runs for the window list: the JavaScript in its own process, no Apple event to an app. */
export const NAMES_WL_SCRIPT = `try
return do shell script "/usr/bin/osascript -l JavaScript ${SE_DIR}/names.js" without altering line endings
on error m number e
return "cg=error " & e & linefeed
end try`;

/** The step that writes the two names scripts and the JavaScript. */
export const NAMES_FILES_STEP = "se-names-files";

/** Write the scripts a pane runs to read the app's window names. */
export function namesFilesScript(): string {
	return `set -e
${write(`${SE_DIR}/names-ae.applescript`, NAMES_AE_SCRIPT, "YEN_AS")}
${write(`${SE_DIR}/names-wl.applescript`, NAMES_WL_SCRIPT, "YEN_AS")}
${write(`${SE_DIR}/names.js`, NAMES_JS, "YEN_JS")}
echo "marker=${NAMES_FILES_STEP}"
`;
}

/**
 * Print a names script's lines with the home, the user and the host names
 * replaced and every byte outside printable ASCII as `?`, so no private name
 * leaves the guest in a window title.
 */
export const NAMES_SANITIZE_PL =
	'BEGIN { $h = $ENV{HOME} // ""; @p = sort { length($b) <=> length($a) } grep { length($_) > 2 } map { $ENV{$_} // "" } qw(YEN_U YEN_N YEN_F YEN_C); } chomp; s/\\r//g; s/\\Q$h\\E/~/g if length($h) > 1; for my $x (@p) { s/\\Q$x\\E/<private>/g; } s/[^\\x20-\\x7e]/?/g; printf "line_%d=%s\\n", $., $_;';

const NAMES_PRINT = `YEN_U="$(id -un)" YEN_N="$(hostname -s)" YEN_F="$(hostname)" YEN_C="$(scutil --get ComputerName 2> /dev/null || true)" perl -ne '${NAMES_SANITIZE_PL}' "$D/script.txt"`;

/** The steps that add and remove one config line while no app runs. */
export const CONFIG_STEPS = {
	add: "se-config-add",
	remove: "se-config-remove",
} as const;

/** Add one line to the app's config, or remove every copy of it, while no app runs. */
export function configLineScript(line: string, on: boolean): string {
	need(/^[a-z-]+ = [A-Za-z0-9:/._-]+$/.test(line), "config line");
	const edit = on
		? `printf '%s\\n' "$L" >> "$C"`
		: `YEN_L="$L" perl -i -ne 'print unless $_ eq "$ENV{YEN_L}\\n"' "$C"`;
	return `set -e
if pgrep -x yen > /dev/null; then echo "stopped=an app runs while the config changes"; exit 1; fi
C="$HOME/Library/Application Support/${DOMAIN}/config.yen"
if [ ! -f "$C" ]; then echo "stopped=the home has no config file"; exit 1; fi
L='${line}'
${edit}
echo "config_count=$(grep -cxF "$L" "$C" || true)"
echo "marker=${on ? CONFIG_STEPS.add : CONFIG_STEPS.remove}"
`;
}

/** Write the AppleScript that splits one pane, named by its UUID, into a pane in `work/<label>`. */
export function splitFileScript(
	label: string,
	from: string,
	direction: "right" | "down",
): string {
	need(LABEL.test(label), "label");
	need(UUID_RE.test(from), "pane id");
	need(direction === "right" || direction === "down", "direction");
	const body = `split terminal id "${from}" direction ${direction} with configuration {initial working directory:"${SE_DIR}/work/${label}"}
return "split"`;
	return `set -e
${write(`${SE_DIR}/split-${label}.applescript`, tell(body), "YEN_AS")}
echo "marker=se-split-${label}"
`;
}

/** Print whether a process has the app or a zmx among its ancestors. */
const ANCESTORS_PL = String.raw`my ($pid, $app) = @ARGV; my (%pp, %c);
open(my $p, "-|", "/bin/ps", "-axo", "pid=,ppid=,comm=") or die;
while (<$p>) { next unless /^\s*(\d+)\s+(\d+)\s+(.*)$/; $pp{$1} = $2; $c{$1} = $3; }
my ($under, $zmx) = ("no", "no"); my $q = $pp{$pid};
for (1 .. 12) { last unless defined $q && $q > 1; $under = "yes" if $q == $app; $zmx = "yes" if $c{$q} =~ m{(^|/)zmx(-[0-9a-f]{16})?$}; $q = $pp{$q}; }
print "eph_under_app=$under\neph_under_zmx=$zmx\n";`;

/**
 * The explicit-command window. `open` writes the AppleScript that opens it;
 * the control opens the same window with a folder and no command. `live`
 * finds its process and reads its session, its socket and its ancestors;
 * `gone` reads whether that process outlived the app.
 */
export function ephemeralScript(
	stage: "open" | "live" | "gone",
	control: boolean,
): string {
	if (stage === "open") {
		const config = control
			? `{initial working directory:"${SE_DIR}/work/e"}`
			: `{command:"/bin/sh ${SE_DIR}/ephemeral.sh"}`;
		return `set -e
${write(`${SE_DIR}/ephemeral.applescript`, tell(`«event GhstNWin» given «class GNwS»:${config}\nreturn "window"`), "YEN_AS")}
echo "marker=se-ephemeral-open"
`;
	}
	if (stage === "gone")
		return `set -e
read -r pid start < "${SE_DIR}/ephemeral-pid.txt"
echo "eph_alive=$([ "$(ps -o lstart= -p "$pid" 2> /dev/null | tr -d ' ')" = "$start" ] && echo yes || echo no)"
echo "marker=se-ephemeral-gone"
`;
	return `set -e
${FIND_SHELL}
F="${SE_DIR}/ephemeral.txt"
i=0
while [ ! -s "$F" ] && [ $i -lt 60 ]; do
  s=$(find_shell e)
  [ -z "$s" ] || echo "$s $(sed -n 's/^session=//p' "${SE_DIR}/p/$s/info.txt") $(sed -n 's/^surface=//p' "${SE_DIR}/p/$s/info.txt")" > "$F"
  [ -s "$F" ] || sleep 0.25
  i=$((i+1))
done
if [ -s "$F" ]; then
  read -r pid session surface < "$F"
  echo "$pid $(ps -o lstart= -p "$pid" | tr -d ' ')" > "${SE_DIR}/ephemeral-pid.txt"
  echo "eph_found=yes"
  echo "eph_session=$session"
  echo "eph_surface=$surface"
  echo "eph_socket=$([ -S "$HOME/${ZMX_STATE}/$surface" ] && echo socket || echo absent)"
  perl -e '${ANCESTORS_PL}' "$pid" "$(cat "${SV_DIR}/app-pid.txt")"
else echo "eph_found=no"; echo "0 none" > "${SE_DIR}/ephemeral-pid.txt"; fi
echo "marker=se-ephemeral-live"
`;
}

/** Count what the privacy daemon logged for Apple events since the first launch: requests, and prompts shown to a person. */
export function appleEventsScript(): string {
	return `set -e
L="${SE_DIR}/tccd.txt"
log show --style compact --info --start "$(date -r "$(cat "${SV_DIR}/t0.txt")" "+%Y-%m-%d %H:%M:%S")" --predicate 'process == "tccd"' > "$L" 2> /dev/null
echo "ae_requests=$(grep -c kTCCServiceAppleEvents "$L" || true)"
echo "ae_prompts=$(grep kTCCServiceAppleEvents "$L" | grep -c PROMPTING || true)"
echo "marker=se-apple-events"
`;
}

/** Copy every client record of the clone's sessions before a fault touches one. */
export function backupRecordsScript(): string {
	return `set -e
mkdir -p "${SE_DIR}/backup"
cp "$HOME/${ZMX_STATE}"/*.zmx "${SE_DIR}/backup/"
echo "backup_files=$(ls "${SE_DIR}/backup" | wc -l | tr -d ' ')"
echo "marker=se-backup"
`;
}

/** Put one session's client record back as the app wrote it. */
export function repairScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
${lineOf(label)}
R="$HOME/${ZMX_STATE}/$uuid.zmx"
[ ! -e "$R" ] || chmod 600 "$R"
cp "${SE_DIR}/backup/$uuid.zmx" "$R"
cmp "${SE_DIR}/backup/$uuid.zmx" "$R"
echo "marker=se-repair-${label}"
`;
}

// ---- the operations runs ----

/** The actions a pane asks the app for, by the command palette's names. */
export const OPS_ACTIONS = ["new_split:right", "new_tab", "undo"] as const;
export type OpsAction = (typeof OPS_ACTIONS)[number];

/**
 * Write the AppleScript a pane runs to ask the app for one action on a pane,
 * named by its UUID: a split or a tab made from that pane, as Command-D and
 * Command-T do, or undo, which then returns the app's panes.
 */
/** The step name of a kill: the marker `killSessionScript` prints for it. */
export function killStep(stage: string, label: string): string {
	need(LABEL.test(stage), "stage");
	need(LABEL.test(label), "label");
	return `se-kill-${stage}-${label}`;
}

/** The step name of a wait: the marker `waitScript` prints for it. */
export function waitStep(seconds: number): string {
	need(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60, "seconds");
	return `se-wait-${seconds}`;
}

/** Sleep in the guest for a whole number of seconds, 1 to 60. */
export function waitScript(seconds: number): string {
	return `sleep ${seconds}\necho "marker=${waitStep(seconds)}"\n`;
}

/** The step name of an action: the marker `actionFileScript` prints for it. */
export function actionStep(name: string): string {
	need(LABEL.test(name), "name");
	return `se-action-${name}`;
}

export function actionFileScript(
	name: string,
	from: string,
	action: OpsAction,
): string {
	need(LABEL.test(name), "name");
	need(UUID_RE.test(from), "pane id");
	need(OPS_ACTIONS.includes(action), "action");
	const ask = `perform action "${action}" on terminal id "${from}"`;
	const body =
		action === "undo" ? `${ask}\ndelay 0.5\n${LAYOUT_BODY}` : `return ${ask}`;
	return `set -e
${write(`${SE_DIR}/${name}.applescript`, tell(body), "YEN_AS")}
echo "marker=${actionStep(name)}"
`;
}

/** Write the AppleScript that closes one pane, named by its UUID, and returns the app's panes after it. */
export function closeFileScript(label: string, uuid: string): string {
	need(LABEL.test(label), "label");
	need(UUID_RE.test(uuid), "pane id");
	const body = `close terminal id "${uuid}"\ndelay 0.5\n${LAYOUT_BODY}`;
	return `set -e
${write(`${SE_DIR}/close-${label}.applescript`, tell(body), "YEN_AS")}
echo "marker=se-close-${label}"
`;
}

/**
 * Find the one live shell that ran the fragment and that no step recorded
 * yet, in `work/<folder>` when a folder is given, and print what it said of
 * itself, its ancestors, and its socket under the home the app used. A shell
 * found once is never found again. `found=no` when none or more than one
 * appeared within the wait.
 */
export function findShellScript(
	tag: string,
	label: string,
	folder: string | null,
	seconds: number,
	home: string | null,
): string {
	need(LABEL.test(tag), "tag");
	need(LABEL.test(label), "label");
	if (folder !== null) need(LABEL.test(folder), "folder");
	need(Number.isInteger(seconds) && seconds > 0 && seconds <= 120, "wait");
	if (home !== null) need(HOME_DIR.test(home), "home");
	const inFolder =
		folder === null
			? ""
			: `\n    grep -qx "pwd=${SE_DIR}/work/${folder}" "$d/info.txt" || continue`;
	return `set -e
${IN_PLACE}
app=$(cat "${SV_DIR}/app-pid.txt")
H="${home ?? "$HOME"}"
touch "${SE_DIR}/found.txt" "${SE_DIR}/sessions.txt"
candidates() {
  for d in "${SE_DIR}"/p/*; do
    p=\${d##*/}
    [ -f "$d/set.txt" ] && [ -f "$d/counter.txt" ] && [ -f "$d/info.txt" ] || continue
    kill -0 "$p" 2> /dev/null || continue
    awk -v p="$p" '$3 == p { f = 1 } END { exit !f }' "${SE_DIR}/sessions.txt" && continue
    grep -qx "$p" "${SE_DIR}/found.txt" && continue${inFolder}
    echo "$p"
  done
  return 0
}
pid=""
n=0
i=0
while [ $i -lt ${seconds * 4} ]; do
  c=$(candidates || true)
  n=$( [ -z "$c" ] && echo 0 || printf '%s\\n' "$c" | wc -l | tr -d ' ')
  if [ "$n" = 1 ]; then pid=$c; break; fi
  sleep 0.25
  i=$((i+1))
done
echo "candidates=$n"
echo "found=$([ -n "$pid" ] && echo yes || echo no)"
if [ -n "$pid" ]; then
  echo "$pid" >> "${SE_DIR}/found.txt"
  echo "${label} $pid" >> "${SE_DIR}/found-labels.txt"
  echo "pid=$pid"
  sed 's/^/out_/' "${SE_DIR}/p/$pid/info.txt"
  surface=$(sed -n 's/^surface=//p' "${SE_DIR}/p/$pid/info.txt")
  perl -e '${ANCESTORS_PL}' "$pid" "$app" | sed 's/^eph_//'
  S="$H/${ZMX_STATE}/$surface"
  echo "socket=$([ -S "$S" ] && echo socket || echo absent)"
  echo "path_bytes=$(printf '%s' "$S" | wc -c | tr -d ' ')"
fi
echo "marker=se-find-${tag}-${label}"
`;
}

/** End one recorded session with the installed app's own CLI while no app runs, as a person would from another terminal. */
export function killSessionScript(label: string, tag: string): string {
	need(LABEL.test(label), "label");
	need(LABEL.test(tag), "tag");
	const out = `${SE_DIR}/kill-${label}`;
	return `set -e
${lineOf(label)}
${IN_PLACE}
test -x "${BUNDLED_CLI}"
rc=0
env -u ZMX_SESSION perl -e 'alarm 20; exec @ARGV' "${BUNDLED_CLI}" sessions kill "$uuid" < /dev/null > "${out}.out" 2> "${out}.err" || rc=$?
echo "asked=yes"
echo "exit=$rc"
echo "said_ended=$(grep -q "^Ended session $uuid" "${out}.out" && echo yes || echo no)"
i=0
while kill -0 "$daemon" 2> /dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
echo "marker=${killStep(tag, label)}"
`;
}

const LAST_SWEEP_KEY = "com.yenchat.yen.persistentSessionReaperLastSweep";

/** Print when the reaper last swept, from the app's own preference, or `none`. */
export function sweepStampScript(tag: string): string {
	need(LABEL.test(tag), "tag");
	return `set -e
echo "stamp=$(defaults read ${DOMAIN} ${LAST_SWEEP_KEY} 2> /dev/null || echo none)"
echo "marker=se-stamp-${tag}"
`;
}

/** Set the reaper's interval and orphan grace for the launches that follow. */
export function reaperPrefsScript(interval: number, grace: number): string {
	for (const v of [interval, grace])
		need(Number.isInteger(v) && v > 0 && v < 100_000, "preference");
	return `set -e
defaults write ${DOMAIN} ${PREF_KEYS.interval} -float ${interval}
defaults write ${DOMAIN} ${PREF_KEYS.grace} -float ${grace}
echo "pref_interval=$(defaults read ${DOMAIN} ${PREF_KEYS.interval})"
echo "pref_grace=$(defaults read ${DOMAIN} ${PREF_KEYS.grace})"
echo "marker=se-reaper"
`;
}

/**
 * Start a detached session in `work/<label>` with the installed app's bundled
 * zmx while no app runs, as a session another copy left behind. `zmx run`
 * creates the session with a shell of its own choosing and types the command
 * into it, so the command replaces that shell with a login zsh, which runs the
 * fragment. The harness then records it like a pane.
 */
export function orphanSessionScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_before=yes"; exit 1; fi
Z="$HOME/${ZMX_STATE}"
B="${APP_PATH}/Contents/Resources/bin/zmx"
test -x "$B" || { echo "stopped=the installed app has no zmx"; exit 1; }
mkdir -p "$Z"
chmod 700 "$Z"
u=$(uuidgen)
cd "${SE_DIR}/work/${label}"
env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV' "$B" run "$u" -d exec /bin/zsh -il < /dev/null > /dev/null 2>&1
i=0
while [ ! -S "$Z/$u" ] && [ $i -lt 40 ]; do sleep 0.25; i=$((i+1)); done
echo "orphan_socket=$([ -S "$Z/$u" ] && echo socket || echo absent)"
echo "marker=se-orphan-${label}"
`;
}

/**
 * Use one session with the installed app's CLI while no app runs: list it,
 * attach to it in a terminal that `script` gives, find the attached client
 * in the process table, detach by hanging the client up, and end the session
 * with the CLI traced by bash, so the trace names the zmx the kill ran. Only
 * base names leave the guest; the trace is removed.
 */
export function buildUseScript(label: string, tag: string): string {
	need(LABEL.test(label), "label");
	need(LABEL.test(tag), "tag");
	const O = `${SE_DIR}/build-${label}`;
	const base = `sed 's#.*/##' | grep -Ex 'zmx(-[0-9a-f]{16})?' || echo none`;
	return `set -e
${lineOf(label)}
${IN_PLACE}
Z="$HOME/${ZMX_STATE}"
test -x "${BUNDLED_CLI}"
copy=$(head -1 "$Z/$uuid.zmx" 2> /dev/null | ${base})
echo "copy=$copy"
current="zmx-$(shasum -a 256 < "${APP_PATH}/Contents/Resources/bin/zmx" | cut -c1-16)"
echo "same_as_current=$([ "$copy" = "$current" ] && echo yes || echo no)"
list() {
  rc=0
  env -u ZMX_SESSION perl -e 'alarm 20; exec @ARGV or exit 127' "${BUNDLED_CLI}" sessions list --porcelain < /dev/null > "${O}.$1" 2> "${O}.$1.err" || rc=$?
  echo "$1_exit=$rc"
  echo "$1_state=$(awk -F'\\t' -v id="$uuid" '$1 == id { print $2; f = 1 } END { if (!f) print "absent" }' "${O}.$1")"
}
list list
n=$((7000 + $(od -An -N1 -tu1 /dev/urandom | tr -d ' ')))
/bin/sleep "$n" | env -u ZMX_SESSION /usr/bin/script -q /dev/null "${BUNDLED_CLI}" sessions attach "$uuid" > /dev/null 2>&1 &
held=$!
c=""; i=0
while [ -z "$c" ] && [ $i -lt 40 ]; do c=$(ps -axww -o pid=,args= | awk -v u="$uuid" -v d="$daemon" '$1 != d && $3 == "attach" && $4 == u { print $1; exit }'); [ -n "$c" ] || sleep 0.25; i=$((i+1)); done
if [ -n "$c" ]; then
  echo "attach_client=$(ps -o args= -p "$c" | awk '{ print $1 }' | ${base})"
  list attached
  kill -HUP "$c" 2> /dev/null || true
  i=0; while kill -0 "$c" 2> /dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
else
  echo "attach_client=none"; echo "attached_exit=none"; echo "attached_state=none"
fi
kill "$held" 2> /dev/null || true
s=$(ps -axo pid=,args= | awk -v n="$n" '$2 == "/bin/sleep" && $3 == n { print $1; exit }')
[ -z "$s" ] || kill "$s" 2> /dev/null || true
wait 2> /dev/null || true
echo "daemon_after_attach=$(kill -0 "$daemon" 2> /dev/null && echo alive || echo gone)"
rc=0
env -u ZMX_SESSION SHELLOPTS=xtrace perl -e 'alarm 20; exec @ARGV' "${BUNDLED_CLI}" sessions kill "$uuid" < /dev/null > "${O}.kill" 2> "${O}.trace" || rc=$?
echo "kill_exit=$rc"
echo "said_ended=$(grep -q "^Ended session $uuid" "${O}.kill" && echo yes || echo no)"
echo "kill_ran=$(awk -v u="$uuid" '/^[+]/ && $NF == u && $(NF-1) == "kill" { p = $(NF-2) } END { print p }' "${O}.trace" | ${base})"
/bin/rm -f "${O}.trace"
i=0; while kill -0 "$daemon" 2> /dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
echo "daemon_after_kill=$(kill -0 "$daemon" 2> /dev/null && echo alive || echo gone)"
echo "marker=se-build-${label}"
`;
}

/** The names of the zmx copies under `bin/`, and when they were read. */
export function copiesScript(tag: string): string {
	need(LABEL.test(tag), "tag");
	return `set -e
${IN_PLACE}
Z="$HOME/${ZMX_STATE}"
echo "copies_t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $(cat "${SV_DIR}/t0.txt")")"
echo "copies=$(ls "$Z/bin" 2> /dev/null | grep -Ex 'zmx-[0-9a-f]{16}' | sort | paste -sd, -)"
echo "marker=se-copies-${tag}"
`;
}

/** Make a fake home for `CFFIXED_USER_HOME` with the app's config in it. */
export function fakeHomeScript(home: string, config: string[]): string {
	need(HOME_DIR.test(home), "home");
	for (const line of config)
		need(/^[a-z-]+ = [A-Za-z0-9:/._-]+$/.test(line), "config line");
	return `set -e
C="${home}/Library/Application Support/${DOMAIN}"
mkdir -p "$C" "${home}/.local/state"
${config.map((l) => `printf '%s\\n' '${l}' >> "$C/config.yen"`).join("\n")}
echo "config_lines=$(wc -l < "$C/config.yen" | tr -d ' ')"
echo "marker=se-fake-home"
`;
}

// ---- the loopback runs ----

/** `IN_PLACE` for a step before any launch: no app ran yet, so none runs beside it. */
export const IN_PLACE_UNLAUNCHED = `test -f "${SV_DIR}/app-pid.txt" || echo 0 > "${SV_DIR}/app-pid.txt"
${IN_PLACE}`;

const HEREDOC_35 = "YEN_35";

/**
 * Write the loopback script and its probe under `<se>/repo/scripts/manual`,
 * so the script finds its probe where it would in a checkout, and run it with
 * the installed app's bundled CLI and zmx. Each check line comes back as an
 * `l_<n>` marker, with the script's exit status.
 */
export function loopbackScript(
	control: boolean,
	script: string,
	probe: string,
): string {
	for (const text of [script, probe])
		need(!text.split("\n").includes(HEREDOC_35), "script text");
	const R = `${SE_DIR}/repo/scripts/manual`;
	const L = `${SE_DIR}/loopback.txt`;
	return `set -e
${IN_PLACE_UNLAUNCHED}
mkdir -p "${R}"
${write(`${R}/35-verify-remote-attach-loopback.sh`, script, HEREDOC_35)}
${write(`${R}/35-remote-attach-probe.pl`, probe, HEREDOC_35)}
B="${APP_PATH}/Contents/Resources/bin"
test -x "$B/yen"
test -x "$B/zmx"
rc=0
env -u ZMX_SESSION YEN_LOOPBACK_CLI="$B/yen" YEN_LOOPBACK_ZMX="$B/zmx" /bin/bash "${R}/35-verify-remote-attach-loopback.sh"${control ? " --control" : ""} < /dev/null > "${L}" 2>&1 || rc=$?
echo "loopback_exit=$rc"
grep -E '^(PASS|FAIL): ' "${L}" | awk '{ printf "l_%d=%s\\n", NR, $0 }'
echo "marker=se-loopback"
`;
}

/**
 * List a socket whose daemon was killed with each app's own CLI, in a home of
 * its own per app: a session started by that bundle's zmx, its build record
 * naming the digest copy as the app writes it, then the daemon ended by its
 * recorded PID. The control keeps the candidate's daemon, so its socket is
 * live. Each listing runs under a limit; the output is digested with the
 * session's UUID and start time replaced.
 */
export function staleListScript(control: boolean): string {
	const one = (app: "release" | "candidate", keep: boolean) =>
		`stale_one ${app} "${STAGE_DIR}/${app}/YEN.app" ${keep ? 1 : 0}`;
	return `set -e
${IN_PLACE_UNLAUNCHED}
stale_one() {
  app=$1; bundle=$2; keep=$3
  H="${SE_DIR}/stale-$app"; Z="$H/${ZMX_STATE}"; W="${SE_DIR}/stale-work"
  mkdir -p "$Z/bin" "$W"
  chmod 700 "$Z" "$Z/bin"
  B="$bundle/Contents/Resources/bin"
  test -x "$B/zmx" && test -x "$B/yen"
  d=$(shasum -a 256 < "$B/zmx" | cut -c1-16)
  cp "$B/zmx" "$Z/bin/zmx-$d"
  u=$(uuidgen)
  n=$((6000 + $(od -An -N1 -tu1 /dev/urandom | tr -d ' ')))
  (cd "$W" && env -i PATH=/usr/bin:/bin HOME="$H" ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV' "$Z/bin/zmx-$d" run "$u" -d exec /bin/sleep "$n" < /dev/null > /dev/null 2>&1)
  s=""; i=0
  while [ -z "$s" ] && [ $i -lt 40 ]; do s=$(ps -axo pid=,args= | awk -v n="$n" '$2 == "/bin/sleep" && $3 == n { print $1; exit }'); [ -n "$s" ] || sleep 0.25; i=$((i+1)); done
  test -n "$s"
  daemon=$(ps -o ppid= -p "$s" | tr -d ' ')
  case "$(basename -- "$(ps -o comm= -p "$daemon")")" in zmx|zmx-????????????????) ;; *) exit 1 ;; esac
  printf '%s\\n' "$Z/bin/zmx-$d" > "$Z/$u.zmx"
  end_session() {
    kill -KILL "$daemon" 2> /dev/null || true
    i=0; while kill -0 "$daemon" 2> /dev/null && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
    kill "$s" 2> /dev/null || true
  }
  [ "$keep" = 1 ] || end_session
  echo "stale_\${app}_daemon=$(kill -0 "$daemon" 2> /dev/null && echo alive || echo gone)"
  echo "stale_\${app}_socket_before=$([ -S "$Z/$u" ] && echo socket || echo absent)"
  O="${SE_DIR}/stale-$app.txt"
  rc=0
  env -i PATH=/usr/bin:/bin HOME="$H" perl -e 'alarm ${STALE_LIST_SECONDS}; exec @ARGV or exit 127' "$B/yen" sessions list --porcelain < /dev/null > "$O" 2> "$O.err" || rc=$?
  echo "stale_\${app}_exit=$rc"
  echo "stale_\${app}_state=$(awk -F'\t' -v id="$u" '$1 == id { print $2; f = 1 } END { if (!f) print "absent" }' "$O")"
  echo "stale_\${app}_sha256=$(awk -F'\t' -v OFS='\t' -v id="$u" '$1 == id { $1 = "<uuid>"; if ($3 != "-") $3 = "<t>" } { print }' "$O" | shasum -a 256 | cut -d' ' -f1)"
  echo "stale_\${app}_socket=$([ -S "$Z/$u" ] && echo socket || echo absent)"
  [ "$keep" = 0 ] || end_session
}
${one("release", false)}
${one("candidate", control)}
echo "marker=se-stale"
`;
}
