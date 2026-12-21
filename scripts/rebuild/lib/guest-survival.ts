// The guest side of the session-survival runs (`_docs/16-rebuild.md` →
// Session survival in the guest): one clone, several app launches, and a
// persistent pane shell that must outlive each in-place replacement of the
// app. Each function returns a script that runs inside the guest through
// `limactl shell ... /bin/sh -s` and prints `key=value` step markers.
//
// The pane shell's first-prompt fragment (`survivalRcFragment`) does three
// things in the shell process itself: it keeps an unexported nonce, a counter
// that the shell advances about once a second while it waits at its prompt,
// and an answer to `SIGUSR1` with the nonce's SHA-256 and the shell's own PID.
// The nonce never leaves the shell's memory: files and markers hold its
// SHA-256 only. The trap counts the request and wakes the line editor
// (`paneWake`), which writes the answers; `sched` runs the beat that writes
// the counter, as in the session runs (`sessionsRcFragment`).

import { paneWake } from "./guest-pane-wake";
import { APP_PATH, RUN_DIR } from "./guest-run";

/** The declared `kind` of a survival record; every other reader of the probes folder skips it by this field. */
export const SURVIVAL_KIND = "session-survival";
export const SV_DIR = `${RUN_DIR}/sv`;
export const STAGE_DIR = `${RUN_DIR}/stage`;
export const SV_CLI_WRAPPER_DIR = `${RUN_DIR}/clibin`;
export const APP_EXECUTABLE = `${APP_PATH}/Contents/MacOS/yen`;
/** The longest a relaunched app may take to hold a client of the session. */
export const CLIENT_WAIT_SECONDS = 150;
/** The longest the first launch may take to run the fragment. */
export const READY_WAIT_SECONDS = 120;
/** How long a handled quit may take before the harness ends the pid. */
export const QUIT_WAIT_SECONDS = 40;

export type AppKind = "release" | "candidate";
export type EndMethod = "quit" | "kill";

const PID = /^[1-9][0-9]{0,6}$/;
const OFFSET = /^-?[0-9]{1,7}$/;
const LABEL = /^[a-z0-9-]{1,40}$/;

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

const write = (path: string, text: string, tag: string) =>
	`cat > "${path}" <<'${tag}'\n${text}\n${tag}\n`;

/**
 * The zsh fragment appended to the pane's `.zshrc`. Its precmd function runs
 * once. The first shell that runs it owns the proof: it writes `set.txt`
 * (`<nonce sha256> <pid> <ZMX_SESSION or none> <parameter type of the nonce>`)
 * and arms the beat and the trap. A later shell (a new pane after a
 * relaunch) only appends its PID to `other-shells.txt`. The trap counts and
 * wakes the line editor; every write comes from the line editor, through
 * `_yen_sv_work` on the wake or `_yen_sv_beat`, which `sched` runs once a
 * second. The steps that read the counter or ask for the digest rely on the
 * pane being at its prompt, which it always is here.
 */
export function survivalRcFragment(dir = SV_DIR): string {
	need(/^\/[A-Za-z0-9._/-]+$/.test(dir), "folder");
	const wake = paneWake("sv", `${dir}/wake`);
	return `_yen_sv_start() {
  precmd_functions=(\${precmd_functions:#_yen_sv_start})
  zmodload zsh/datetime zsh/system zsh/sched || return
  if [[ -e "${dir}/set.txt" ]]; then
    print -r -- "$sysparams[pid]" >> "${dir}/other-shells.txt"
    return
  fi
  local raw d
  raw=$(/usr/bin/od -An -N16 -tx1 /dev/urandom)
  typeset -g _yen_sv_nonce=\${raw//[^0-9a-f]/}
  d=$(print -rn -- "$_yen_sv_nonce" | /usr/bin/shasum -a 256)
  typeset -g _yen_sv_digest=\${d%% *}
  typeset -gi _yen_sv_n=0 _yen_sv_asked=0 _yen_sv_said=0 _yen_sv_pend=1 _yen_sv_wake=-1
${wake.setup}  TRAPUSR1() { (( ++_yen_sv_asked )); _yen_sv_nudge; return 0; }
  sched +1 _yen_sv_beat
  print -r -- "$_yen_sv_digest $sysparams[pid] \${ZMX_SESSION:-none} \${parameters[_yen_sv_nonce]}" > "${dir}/set.txt"
}
_yen_sv_beat() {
  sched +1 _yen_sv_beat
  (( ++_yen_sv_n ))
  print -r -- "$_yen_sv_n $EPOCHREALTIME" >> "${dir}/counter.txt"
  _yen_sv_work
}
${wake.functions}_yen_sv_work() {
  while (( _yen_sv_said < _yen_sv_asked )); do
    (( ++_yen_sv_said ))
    print -r -- "$_yen_sv_digest $sysparams[pid] $EPOCHREALTIME" >> "${dir}/answers.txt"
  done
  return 0
}
typeset -ga precmd_functions
precmd_functions+=(_yen_sv_start)
`;
}

/**
 * Read a process table (`pid ppid lstart args` lines) and print the facts of
 * one sample: the app, the pane shell, the zmx daemon (the shell's parent, or
 * the recorded daemon when one is given) and the session's clients, which are
 * the processes other than the daemon whose arguments attach the session.
 * Start times are seconds after the run's first launch. Only base names are
 * printed. Arguments: table, app pid, shell pid, daemon pid (0 to derive it),
 * session name, first-launch epoch.
 */
export const FACTS_PL = String.raw`use strict; use warnings; use Time::Local;
my ($file, $app, $shell, $daemon, $session, $t0) = @ARGV;
my %mon = (Jan=>0,Feb=>1,Mar=>2,Apr=>3,May=>4,Jun=>5,Jul=>6,Aug=>7,Sep=>8,Oct=>9,Nov=>10,Dec=>11);
open(my $f, "<", $file) or die "no table\n";
my (%ppid, %start, %args);
while (my $l = <$f>) {
  next unless $l =~ /^\s*(\d+)\s+(\d+)\s+\w{3}\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})\s+(.*)$/;
  $ppid{$1} = $2; $start{$1} = timelocal($7, $6, $5, $4, $mon{$3}, $8) - $t0; $args{$1} = $9;
}
sub name { my $a = shift // ""; my ($e) = split(/ /, $a, 2); $e //= ""; $e =~ s{^.*/}{}; $e =~ s/^-//; return $e eq "" ? "none" : $e; }
sub alive { my $p = shift; return ($p && exists $ppid{$p}) ? "yes" : "no"; }
sub under { my ($p, $top) = @_; for (1 .. 12) { return "yes" if defined $p && $top && $p == $top; last unless defined $p && $p > 1; $p = $ppid{$p}; } return "no"; }
sub show { my ($k, $p) = @_; my $a = alive($p);
  print $k . "_alive=$a\n";
  print $k . "_start=", ($a eq "yes" ? $start{$p} : "none"), "\n";
  print $k . "_name=", ($a eq "yes" ? name($args{$p}) : "none"), "\n"; }
show("app", $app);
show("shell", $shell);
print "shell_ppid=", (alive($shell) eq "yes" ? $ppid{$shell} : "none"), "\n";
my $d = $daemon || (alive($shell) eq "yes" ? $ppid{$shell} : 0);
print "daemon_pid=", ($d || "none"), "\n";
show("daemon", $d);
my @clients = grep { $_ != $d && name($args{$_}) =~ /^zmx(-[0-9a-f]{16})?$/ && $args{$_} =~ /(^|\s)attach\s+\Q$session\E(\s|$)/ } sort { $a <=> $b } keys %args;
@clients = () if $session eq "none";
print "client_count=", scalar(@clients), "\n";
my $c = $clients[0];
print "client_pid=", ($c // "none"), "\n";
print "client_name=", (defined $c ? name($args{$c}) : "none"), "\n";
print "client_under_app=", (defined $c ? under($c, $app) : "no"), "\n";
print "client_same_build=", (defined $c && $d && exists $args{$d} && name($args{$c}) eq name($args{$d}) ? "yes" : "no"), "\n";
print "clients_under_app=", scalar(grep { under($_, $app) eq "yes" } @clients), "\n";
print "END\n";`;

/** How long each launched app runs before the next transition: past the reaper's first sweep, 30 s after launch. */
export const DWELL_SECONDS = 40;

/** Install the facts reader and the quit request into the survival folder. */
export function survivalToolsScript(): string {
	return `set -e
mkdir -p "${SV_DIR}"
${write(`${SV_DIR}/facts.pl`, FACTS_PL, "YEN_PL")}
${write(`${SV_DIR}/quit.js`, QUIT_JS, "YEN_JS")}
echo "marker=sv-tools"
`;
}

/**
 * Ask the app with the recorded pid to quit through AppKit
 * (`NSRunningApplication.terminate`), which the app handles like Quit:
 * `applicationShouldTerminate` and `applicationWillTerminate` run.
 */
export const QUIT_JS = `ObjC.import("AppKit");
function run(argv) {
  var a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  if (!a || a.isNil()) return "nil";
  if (a.bundleIdentifier.js !== "com.yenchat.yen") return "other";
  return a.terminate ? "sent" : "refused";
}`;

/** Copy the installed release to the stage folder before it ever runs, and record its executable digest. */
export function stageReleaseScript(): string {
	return `set -e
test -d "${APP_PATH}"
mkdir -p "${STAGE_DIR}/release"
ditto "${APP_PATH}" "${STAGE_DIR}/release/YEN.app"
codesign --verify --deep --strict "${STAGE_DIR}/release/YEN.app"
echo "codesign=verified"
echo "executable_sha256=$(shasum -a 256 "${STAGE_DIR}/release/YEN.app/Contents/MacOS/yen" | cut -d' ' -f1)"
echo "marker=sv-stage-release"
`;
}

/** Unpack the pushed candidate archive (`app.tgz`) into the stage folder after its digest is checked. */
export function stageCandidateScript(archiveSha256: string): string {
	need(/^[0-9a-f]{64}$/.test(archiveSha256), "archive digest");
	const C = `${STAGE_DIR}/candidate/YEN.app`;
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/app.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
echo "archive_sha256=verified"
echo "archive_quarantine=$(xattr "${RUN_DIR}/app.tgz" | grep -c com.apple.quarantine || true)"
mkdir -p "${STAGE_DIR}/candidate"
tar -xzf "${RUN_DIR}/app.tgz" -C "${STAGE_DIR}/candidate"
test -d "${C}"
echo "app_quarantine=$(xattr -r "${C}" | grep -c com.apple.quarantine || true)"
echo "codesign=$(codesign --verify --deep --strict "${C}" > /dev/null 2>&1 && echo verified || echo failed)"
echo "signature=$(codesign -dv "${C}" 2>&1 | grep -q '^Signature=adhoc$' && echo adhoc || echo other)"
echo "gatekeeper=$(spctl -a -t exec "${C}" > /dev/null 2>&1 && echo accepted || echo rejected)"
echo "bundle_id=$(defaults read "${C}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${C}/Contents/Info.plist" CFBundleShortVersionString)"
echo "commit=$(defaults read "${C}/Contents/Info.plist" YENCommit)"
echo "executable_sha256=$(shasum -a 256 "${C}/Contents/MacOS/yen" | cut -d' ' -f1)"
echo "marker=sv-stage-candidate"
`;
}

/**
 * Prepare the home: the recording CLI wrapper that keeps the first-prompt
 * detect on the checkout's CLI (as the app probes do), `YEN_BIN_DIR`, and the
 * survival fragment in `.zshrc`.
 */
export function survivalHomeScript(): string {
	return `set -e
test -x "${RUN_DIR}/cli/yen-cli/bin/yen"
mkdir -p "${SV_CLI_WRAPPER_DIR}" "${SV_DIR}"
cat > "${SV_CLI_WRAPPER_DIR}/yen" <<'YEN_WRAP'
#!/bin/sh
echo call >> "${RUN_DIR}/cli-calls.txt"
exec "${RUN_DIR}/cli/yen-cli/bin/yen" "$@"
YEN_WRAP
chmod 755 "${SV_CLI_WRAPPER_DIR}/yen"
echo "zshrc_before=$(test -e "$HOME/.zshrc" && echo yes || echo no)"
cat >> "$HOME/.zshrc" <<'YEN_RC'
export YEN_BIN_DIR="${SV_CLI_WRAPPER_DIR}"
YEN_RC
cat >> "$HOME/.zshrc" <<'YEN_SV'
${survivalRcFragment()}YEN_SV
echo "fragment_lines=$(grep -c . "$HOME/.zshrc" | tr -d ' ')"
echo "marker=sv-home"
`;
}

/**
 * Launch the installed app by path; no YEN process may run before. Records
 * the new pid and its start in `app-pid.txt`, and the first launch's epoch
 * in `t0.txt`, which every later time is measured from.
 */
export function launchAppScript(index: number): string {
	need(Number.isInteger(index) && index >= 1 && index <= 9, "launch index");
	const S = SV_DIR;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_before=yes"; exit 1; fi
echo "app_before=no"
test -f "${S}/t0.txt" || date +%s > "${S}/t0.txt"
open -a "${APP_PATH}" 2> "${S}/open-stderr-${index}.txt" && echo "open_exit=0" || echo "open_exit=$?"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
test -n "$pid"
echo "app_pid=$pid"
echo "app_count=$(pgrep -x yen | wc -l | tr -d ' ')"
echo "app_executable=$(ps -o comm= -p "$pid")"
echo "$pid" > "${S}/app-pid.txt"
echo "marker=sv-launch-${index}"
`;
}

/** Wait until the first pane shell ran the fragment and counted three times; print the set line's public fields. */
export function readyScript(): string {
	const S = SV_DIR;
	return `set -e
i=0
while [ $i -lt ${READY_WAIT_SECONDS * 2} ]; do
  if [ -f "${S}/set.txt" ] && [ -f "${S}/counter.txt" ] && [ "$(wc -l < "${S}/counter.txt" | tr -d ' ')" -ge 3 ]; then break; fi
  sleep 0.5; i=$((i+1))
done
test -f "${S}/set.txt"
read digest spid session ntype < "${S}/set.txt"
echo "ready_seconds=$((i / 2))"
echo "set_digest=$digest"
echo "set_pid=$spid"
echo "set_session=$( [ "$session" = none ] && echo none || echo present)"
echo "nonce_type=$ntype"
echo "marker=sv-ready"
`;
}

const SET_READ = `t0=$(cat "${SV_DIR}/t0.txt")
read digest spid session ntype < "${SV_DIR}/set.txt"`;

/**
 * One sample of the facts: the table goes to `ps-<label>.txt`; the markers
 * name the app, its executable digest, the shell, the daemon, the session's
 * clients, the counter's last line and the other shells.
 */
export function sampleScript(label: string, daemonPid = 0): string {
	need(LABEL.test(label), "label");
	need(daemonPid === 0 || PID.test(String(daemonPid)), "daemon pid");
	const S = SV_DIR;
	return `set -e
${SET_READ}
app=$(cat "${S}/app-pid.txt")
ps -axww -o pid=,ppid=,lstart=,args= > "${S}/ps-${label}.txt"
perl "${S}/facts.pl" "${S}/ps-${label}.txt" "$app" "$spid" ${daemonPid} "$session" "$t0" | grep -v '^END$'
echo "app_pid=$app"
if [ "$(ps -o comm= -p "$app" 2>/dev/null || true)" = "${APP_EXECUTABLE}" ]; then
  echo "app_exe_sha256=$(shasum -a 256 "${APP_EXECUTABLE}" | cut -d' ' -f1)"
else echo "app_exe_sha256=none"; fi
echo "counter_lines=$(wc -l < "${S}/counter.txt" | tr -d ' ')"
tail -1 "${S}/counter.txt" | awk -v t0="$t0" '{ printf "counter_last=%d|%.2f\\n", $1, $2 - t0 }'
echo "other_shells=$(if [ -f "${S}/other-shells.txt" ]; then wc -l < "${S}/other-shells.txt" | tr -d ' '; else echo 0; fi)"
echo "sample_t=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $t0")"
echo "marker=sv-sample-${label}"
`;
}

/**
 * Signal the recorded pane shell with SIGUSR1, only while the pid still is
 * that shell (same start, a zsh), and print its answer: the digest, the PID
 * that wrote it and the time.
 */
export function trapScript(label: string, shellStart: number): string {
	need(LABEL.test(label), "label");
	need(OFFSET.test(String(shellStart)), "shell start");
	const S = SV_DIR;
	return `set -e
${SET_READ}
ps -axww -o pid=,ppid=,lstart=,args= > "${S}/ps-trap-${label}.txt"
facts=$(perl "${S}/facts.pl" "${S}/ps-trap-${label}.txt" 0 "$spid" 0 "$session" "$t0")
now_start=$(printf '%s\\n' "$facts" | sed -n 's/^shell_start=//p')
now_name=$(printf '%s\\n' "$facts" | sed -n 's/^shell_name=//p')
count() { if [ -f "${S}/answers.txt" ]; then wc -l < "${S}/answers.txt" | tr -d ' '; else echo 0; fi; }
if [ "$now_start" = "${shellStart}" ] && [ "$now_name" = zsh ]; then
  n0=$(count)
  kill -USR1 "$spid"
  i=0
  while [ "$(count)" -le "$n0" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
  if [ "$(count)" -gt "$n0" ]; then
    echo "trap_answered=yes"
    tail -1 "${S}/answers.txt" | awk -v t0="$t0" '{ printf "trap_digest=%s\\ntrap_pid=%s\\ntrap_t=%.2f\\n", $1, $2, $3 - t0 }'
  else echo "trap_answered=no"; echo "trap_reason=no-answer"; fi
else
  echo "trap_answered=no"; echo "trap_reason=not-the-recorded-shell"
fi
echo "marker=sv-trap-${label}"
`;
}

/**
 * End the recorded app, only while its pid still is that app: a quit the app
 * handles (`QUIT_JS`) or SIGKILL. A quit that leaves the app running after
 * QUIT_WAIT_SECONDS is recorded and then the pid is killed.
 */
export function endAppScript(
	method: EndMethod,
	appStart: number,
	label: string,
): string {
	need(method === "quit" || method === "kill", "end method");
	need(OFFSET.test(String(appStart)), "app start");
	need(LABEL.test(label), "label");
	const S = SV_DIR;
	const quit = `q=$(perl -e 'alarm 20; exec @ARGV' /usr/bin/osascript -l JavaScript "${S}/quit.js" "$app" 2> /dev/null || echo error)
echo "quit_request=$q"
i=0
while kill -0 "$app" 2> /dev/null && [ $i -lt ${QUIT_WAIT_SECONDS * 2} ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$app" 2> /dev/null; then kill -KILL "$app"; echo "ended_by=quit-timeout-kill"; else echo "ended_by=quit"; echo "quit_seconds=$((i / 2))"; fi`;
	const kill = `kill -KILL "$app"
echo "ended_by=kill"`;
	return `set -e
${SET_READ}
app=$(cat "${S}/app-pid.txt")
ps -axww -o pid=,ppid=,lstart=,args= > "${S}/ps-end-${label}.txt"
facts=$(perl "${S}/facts.pl" "${S}/ps-end-${label}.txt" "$app" 0 0 none "$t0")
test "$(printf '%s\\n' "$facts" | sed -n 's/^app_start=//p')" = "${appStart}"
test "$(ps -o comm= -p "$app")" = "${APP_EXECUTABLE}"
${method === "quit" ? quit : kill}
i=0
while kill -0 "$app" 2> /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "app_gone=$(kill -0 "$app" 2> /dev/null && echo no || echo yes)"
sleep 3
echo "marker=sv-end-${label}"
`;
}

/** The negative control: end the recorded zmx daemon with SIGKILL, only while its pid still is that daemon. */
export function endDaemonScript(
	daemonPid: number,
	daemonStart: number,
): string {
	need(PID.test(String(daemonPid)), "daemon pid");
	need(OFFSET.test(String(daemonStart)), "daemon start");
	const S = SV_DIR;
	return `set -e
${SET_READ}
ps -axww -o pid=,ppid=,lstart=,args= > "${S}/ps-daemon-end.txt"
facts=$(perl "${S}/facts.pl" "${S}/ps-daemon-end.txt" 0 "$spid" ${daemonPid} "$session" "$t0")
test "$(printf '%s\\n' "$facts" | sed -n 's/^daemon_start=//p')" = "${daemonStart}"
printf '%s\\n' "$facts" | grep -Eq '^daemon_name=zmx(-[0-9a-f]{16})?$'
kill -KILL ${daemonPid}
i=0
while kill -0 ${daemonPid} 2> /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "daemon_gone=$(kill -0 ${daemonPid} 2> /dev/null && echo no || echo yes)"
sleep 2
echo "shell_gone=$(kill -0 "$spid" 2> /dev/null && echo no || echo yes)"
echo "marker=sv-end-daemon"
`;
}

/** Replace the installed bundle in place with a staged one while no YEN process runs. */
export function replaceScript(kind: AppKind): string {
	need(kind === "release" || kind === "candidate", "kind");
	const from = `${STAGE_DIR}/${kind}/YEN.app`;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
test -d "${from}" || { echo "stopped=the staged app is absent"; exit 1; }
/bin/rm -R "${APP_PATH}" 2>&1 || { echo "stopped=the installed app was not removed"; exit 1; }
test ! -e "${APP_PATH}" || { echo "stopped=the installed app is still there"; exit 1; }
ditto "${from}" "${APP_PATH}" 2>&1 || { echo "stopped=the copy failed"; exit 1; }
echo "codesign=$(codesign --verify --deep --strict "${APP_PATH}" > /dev/null 2>&1 && echo verified || echo failed)"
echo "installed_exe_sha256=$(shasum -a 256 "${APP_EXECUTABLE}" | cut -d' ' -f1)"
echo "bundle_id=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleShortVersionString)"
echo "marker=sv-replace-${kind}"
`;
}

/** Poll until a client of the session runs under the recorded app, for at most CLIENT_WAIT_SECONDS; never fails on a timeout. */
export function waitClientScript(label: string): string {
	need(LABEL.test(label), "label");
	const S = SV_DIR;
	return `set -e
${SET_READ}
app=$(cat "${S}/app-pid.txt")
found=no
i=0
while [ $i -lt ${CLIENT_WAIT_SECONDS} ]; do
  ps -axww -o pid=,ppid=,lstart=,args= > "${S}/ps-wait-${label}.txt"
  if perl "${S}/facts.pl" "${S}/ps-wait-${label}.txt" "$app" "$spid" 0 "$session" "$t0" | grep -q '^client_under_app=yes$'; then found=yes; break; fi
  sleep 1; i=$((i+1))
done
echo "client_found=$found"
echo "client_wait_seconds=$i"
echo "marker=sv-wait-${label}"
`;
}

/**
 * The names, sizes and digests of the app's preference and saved state:
 * the exported preference domain and each top-level key with a digest of its
 * value, and every regular file under the saved application state, the
 * Application Support folder and `.local/state/yen`. Paths are relative to
 * the home.
 */
export function stateScript(label: string): string {
	need(LABEL.test(label), "label");
	const S = SV_DIR;
	return `set -e
P="${S}/prefs-${label}.plist"
if defaults export com.yenchat.yen "$P" 2> /dev/null; then
  echo "prefs_export=$(stat -f %z "$P")|$(shasum -a 256 "$P" | cut -d' ' -f1)"
  n=0
  plutil -p "$P" | sed -n 's/^  "\\(.*\\)" => .*/\\1/p' | sort > "${S}/prefs-keys-${label}.txt"
  while IFS= read -r k; do
    n=$((n+1))
    echo "pref_$n=$(defaults read com.yenchat.yen "$k" 2> /dev/null | shasum -a 256 | cut -d' ' -f1)|$k"
  done < "${S}/prefs-keys-${label}.txt"
  echo "pref_count=$n"
else echo "prefs_export=none"; echo "pref_count=0"; fi
n=0
for root in "Library/Preferences/com.yenchat.yen.plist" "Library/Saved Application State/com.yenchat.yen.savedState" "Library/Application Support/com.yenchat.yen" ".local/state/yen"; do
  [ -e "$HOME/$root" ] || continue
  find "$HOME/$root" -type f | sort > "${S}/state-files.txt"
  while IFS= read -r f; do
    n=$((n+1))
    echo "file_$n=$(stat -f %z "$f")|$(shasum -a 256 "$f" | cut -d' ' -f1)|\${f#$HOME/}"
  done < "${S}/state-files.txt"
done
echo "file_count=$n"
echo "marker=sv-state-${label}"
`;
}

/** The survival folder, packed to standard output as a gzipped tar, for local scratch only. */
export function collectSurvivalScript(): string {
	return `set -e
for d in "Saved Application State" Preferences "Application Support" Caches HTTPStorages WebKit; do find "$HOME/Library/$d" -maxdepth 1 -iname "*yen*"; done > "${SV_DIR}/yen-library-paths.txt" 2> /dev/null || true
log show --style syslog --info --start "$(date -r "$(cat "${SV_DIR}/t0.txt")" "+%Y-%m-%d %H:%M:%S")" --predicate 'process == "yen" OR subsystem BEGINSWITH "com.yenchat"' > "${SV_DIR}/app-log.txt" 2> /dev/null || true
tar -czf - -C "${RUN_DIR}" sv
`;
}

// ---- host-side parsing of the markers ----

export interface ProcessFact {
	pid: number | null;
	alive: boolean;
	start: number | null;
	name: string | null;
}

export interface Sample {
	label: string;
	t: number;
	app: ProcessFact & { exe_sha256: string | null };
	shell: ProcessFact & { ppid: number | null };
	daemon: ProcessFact;
	client: {
		count: number;
		pid: number | null;
		name: string | null;
		under_app: boolean;
		under_app_count: number;
		/** Whether the client runs the same zmx copy as the daemon. */
		same_build: boolean;
	};
	counter: { lines: number; last_n: number | null; last_t: number | null };
	other_shells: number;
}

const num = (v: string | undefined): number | null =>
	v === undefined || v === "none" || v === "" || Number.isNaN(Number(v))
		? null
		: Number(v);
const nameOf = (v: string | undefined): string | null =>
	v === undefined || v === "none" ? null : v;

function proc(kv: Map<string, string>, key: string, pid?: string): ProcessFact {
	return {
		pid: num(pid ?? kv.get(`${key}_pid`)),
		alive: kv.get(`${key}_alive`) === "yes",
		start: num(kv.get(`${key}_start`)),
		name: nameOf(kv.get(`${key}_name`)),
	};
}

/** The facts of one sample step; throws when a marker the proof needs is absent. */
export function sampleOf(
	kv: Map<string, string>,
	label: string,
	shellPid: number,
): Sample {
	for (const key of [
		"sample_t",
		"app_alive",
		"shell_alive",
		"daemon_alive",
		"client_count",
		"counter_lines",
		"other_shells",
	])
		if (kv.get(key) === undefined)
			throw new Error(`sample ${label}: no ${key} marker`);
	const [n, t] = (kv.get("counter_last") ?? "").split("|");
	const exe = kv.get("app_exe_sha256");
	return {
		label,
		t: Number(kv.get("sample_t")),
		app: {
			...proc(kv, "app"),
			exe_sha256: exe && /^[0-9a-f]{64}$/.test(exe) ? exe : null,
		},
		shell: {
			...proc(kv, "shell", String(shellPid)),
			ppid: num(kv.get("shell_ppid")),
		},
		daemon: proc(kv, "daemon"),
		client: {
			count: Number(kv.get("client_count")),
			pid: num(kv.get("client_pid")),
			name: nameOf(kv.get("client_name")),
			under_app: kv.get("client_under_app") === "yes",
			under_app_count: Number(kv.get("clients_under_app") ?? 0),
			same_build: kv.get("client_same_build") === "yes",
		},
		counter: {
			lines: Number(kv.get("counter_lines")),
			last_n: num(n),
			last_t: num(t),
		},
		other_shells: Number(kv.get("other_shells")),
	};
}

export interface TrapAnswer {
	answered: boolean;
	digest: string | null;
	pid: number | null;
	t: number | null;
	reason: string | null;
}

export function trapOf(kv: Map<string, string>): TrapAnswer {
	const answered = kv.get("trap_answered");
	if (answered !== "yes" && answered !== "no")
		throw new Error("the trap step printed no answer marker");
	const digest = kv.get("trap_digest");
	return {
		answered: answered === "yes",
		digest: digest && /^[0-9a-f]{64}$/.test(digest) ? digest : null,
		pid: num(kv.get("trap_pid")),
		t: num(kv.get("trap_t")),
		reason: nameOf(kv.get("trap_reason")),
	};
}

export interface StateSnapshot {
	label: string;
	prefs_export: { size: number; sha256: string } | null;
	pref_keys: { key: string; value_sha256: string }[];
	files: { path: string; size: number; sha256: string }[];
}

/** The state snapshot of one `stateScript` step. */
export function stateOf(kv: Map<string, string>, label: string): StateSnapshot {
	const pe = kv.get("prefs_export");
	const [size, digest] = (pe ?? "").split("|");
	const prefCount = Number(kv.get("pref_count"));
	const fileCount = Number(kv.get("file_count"));
	if (!Number.isInteger(prefCount) || !Number.isInteger(fileCount))
		throw new Error(`state ${label}: no counts`);
	const pref_keys = Array.from({ length: prefCount }, (_, i) => {
		const line = kv.get(`pref_${i + 1}`) ?? "";
		const at = line.indexOf("|");
		if (at !== 64) throw new Error(`state ${label}: pref ${i + 1} malformed`);
		return { key: line.slice(65), value_sha256: line.slice(0, 64) };
	});
	const files = Array.from({ length: fileCount }, (_, i) => {
		const parts = (kv.get(`file_${i + 1}`) ?? "").split("|");
		if (parts.length < 3)
			throw new Error(`state ${label}: file ${i + 1} malformed`);
		return {
			path: parts.slice(2).join("|"),
			size: Number(parts[0]),
			sha256: String(parts[1]),
		};
	});
	return {
		label,
		prefs_export:
			pe && pe !== "none"
				? { size: Number(size), sha256: String(digest) }
				: null,
		pref_keys,
		files,
	};
}

/** The counter file's lines as `[n, seconds after the first launch]`. */
export function counterSeries(text: string, t0: number): [number, number][] {
	const out: [number, number][] = [];
	for (const line of text.split("\n")) {
		const m = line.match(/^(\d+) (\d+(?:\.\d+)?)$/);
		if (!m) continue;
		out.push([Number(m[1]), Math.round((Number(m[2]) - t0) * 100) / 100]);
	}
	return out;
}

/** Let the running app work for DWELL_SECONDS before the next sample. */
export function dwellScript(label: string): string {
	need(LABEL.test(label), "label");
	return `sleep ${DWELL_SECONDS}\necho "marker=sv-dwell-${label}"\n`;
}
