// The guest side of the upgrade acceptance runs (`_docs/16-rebuild.md` →
// Upgrade runs in the guest): 1.313 from its release image on a fixture home,
// a handled quit, the signed candidate put in place over /Applications/YEN.app
// with `ditto`, a launch by path, and, for the downgrade, the release copy put
// back the same way. Each function returns a script that runs inside the guest
// through `limactl shell ... /bin/sh -s` and prints `key=value` step markers.
//
// The kept pane shell runs the survival fragment (`survivalRcFragment`) from
// `.zshenv`, so the fixture's `.zshrc` keeps its bytes. Commands the kept shell
// runs after the transition are typed into its session with the 1.313 zmx
// copy's `send`, the PTY input a client of the session writes, so each one is
// a real command line followed by a real prompt.

import { RUN_DIR } from "./guest-run";
import { SV_DIR } from "./guest-survival";
import { HOME_MEDIA_DIRS } from "./guest-upgrade-facts";

export const UP_DIR = `${RUN_DIR}/up`;
/** The project folder the kept shell changes into: outside the home, so 1.313's home-rooted detect never covers it. */
export const UP_PROJECT = `${UP_DIR}/proj`;
export const ZMX_STATE = ".local/state/yen/zmx";
/** How long the kept shell's next-prompt detect may take before the step reads what it has. */
export const KEPT_CLI_WAIT_SECONDS = 60;
/** The config file a release launch names in `YEN_CONFIG_PATH`, and the `term` it sets. */
export const ALT_CONFIG = `${UP_DIR}/alt-config.yen`;
export const ALT_TERM = "xterm-256color";
/** The detect library the kept shell's CLI call loads: `bin/yen` is the same file in 1.313 and the candidate, this one is not. */
export const CLI_LIB = "Contents/Resources/lib/ide/common.sh";

/** How the run moves between builds; the record keeps it in `transition.method` so a Sparkle rehearsal can repeat the rows. */
export const TRANSITION_METHOD = {
	end: "handled quit: NSRunningApplication.terminate on the recorded pid",
	replace: "ditto of the staged signed bundle over /Applications/YEN.app",
	launch: "open -a /Applications/YEN.app (launch by path)",
} as const;

const LABEL = /^[a-z0-9-]{1,40}$/;
const PID = /^[1-9][0-9]{0,6}$/;
/** What a typed command line may hold: no quote, backslash, dollar-paren or backtick outside the fixed forms below. */
const TYPED = /^[A-Za-z0-9 _./|>$:=;"-]{1,200}$/;

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/**
 * The fragment every pane shell runs once at its first prompt, after the rc
 * files: it moves the history file into the run folder (so a typed command
 * writes nothing in the home), appends `<pid> <TERM>` to `prompts.txt` and,
 * when `bell` is set, rings the bell once, which loads the notification sound
 * manager in both builds.
 */
export function upPromptFragment(bell: boolean): string {
	return `_yen_up_first() {
  precmd_functions=(\${precmd_functions:#_yen_up_first})
  HISTFILE="${UP_DIR}/history-$$"
  unsetopt share_history inc_append_history 2> /dev/null
  print -r -- "$$ \${TERM:-none}" >> "${UP_DIR}/prompts.txt"
${bell ? "  print -n '\\a' > /dev/tty\n" : ""}}
typeset -ga precmd_functions
precmd_functions+=(_yen_up_first)
`;
}

/**
 * Prepare the home: the run folder, the project folder with a package.json,
 * the release-launch config, and `.zshenv` with the prompt fragment and, for a
 * sessions run, the survival fragment.
 */
export function upHomeScript(fragment: string, bell: boolean): string {
	return `set -e
mkdir -p "${UP_DIR}" "${UP_PROJECT}" "${SV_DIR}"
printf '{"name":"upgrade-fixture-project","private":true}\\n' > "${UP_PROJECT}/package.json"
printf '%s\\n' "command = /bin/zsh" "auto-update = off" "term = ${ALT_TERM}" > "${ALT_CONFIG}"
echo "zshenv_before=$(test -e "$HOME/.zshenv" && echo yes || echo no)"
cat >> "$HOME/.zshenv" <<'YEN_UP'
${upPromptFragment(bell)}${fragment}YEN_UP
echo "zshenv_lines=$(grep -c . "$HOME/.zshenv" | tr -d ' ')"
echo "marker=up-home"
`;
}

/** The live session's name and its zmx copy, read from the kept shell's set line and its `.zmx` record. */
const SESSION = `read digest spid uuid ntype < "${SV_DIR}/set.txt"
Z="$HOME/${ZMX_STATE}"
B=$(head -1 "$Z/$uuid.zmx" 2> /dev/null || true)`;

/**
 * Type one command line into the kept shell's session through the session's
 * own zmx copy, then wait for the shell's prompt to come back (its trap
 * answers only at the prompt). Never fails: the markers say what happened.
 */
export function sendScript(label: string, line: string): string {
	need(LABEL.test(label), "label");
	need(line === "" || TYPED.test(line), "typed line");
	return `set -e
${SESSION}
if [ -x "$B" ] && [ -S "$Z/$uuid" ]; then
  rc=0
  printf '%s\\r' '${line}' | env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" send "$uuid" > /dev/null 2>&1 || rc=$?
  echo "send_exit=$rc"
else echo "send_exit=no-session"; fi
sleep 2
echo "marker=up-send-${label}"
`;
}

/**
 * The kept shell's next-prompt CLI call: a process watcher records every
 * process whose arguments run a bundled `Resources/bin/yen`, with its parent
 * chain, while the kept shell changes into the project folder; once the
 * detect has ended, an empty line gives the shell the prompt at which its
 * integration applies the result, and a typed line writes the shell's own
 * PID, YEN_BIN_DIR and YEN_PROJECT_ROOT. Prints the digest of the CLI at
 * the path the shell resolves.
 */
export function keptCliScript(): string {
	const U = UP_DIR;
	const send = (line: string) =>
		`printf '%s\\r' '${line}' | env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" send "$uuid" > /dev/null 2>&1 || echo "send_failed=1"`;
	return `set -e
${SESSION}
if [ ! -x "$B" ] || [ ! -S "$Z/$uuid" ]; then echo "kept_cli=no-session"; echo "marker=up-kept-cli"; exit 0; fi
: > "${U}/watch.txt"
perl -MTime::HiRes=time -e '
  my ($out, $limit) = @ARGV; my $end = time + $limit;
  open(my $o, ">>", $out) or die; select((select($o), $| = 1)[0]);
  my %seen;
  while (time < $end) {
    my %pp; my %args;
    for (qx(/bin/ps -axww -o pid=,ppid=,args=)) { next unless /^\\s*(\\d+)\\s+(\\d+)\\s+(.*)$/; $pp{$1} = $2; $args{$1} = $3; }
    for my $p (keys %args) {
      next unless $args{$p} =~ m{(\\S*/Contents/Resources/(?:bin/yen|commands/core/([a-z-]+)))(?:\\s+(.*))?$};
      my ($path, $sub, $rest) = ($1, $2, $3 // "");
      next if $seen{"$p $path"};
      $seen{"$p $path"} = 1;
      my @chain; my $q = $pp{$p}; for (1 .. 8) { last unless defined $q && $q > 1; push @chain, $q; $q = $pp{$q}; }
      my $cmd = defined $sub ? "$sub $rest" : $rest; $cmd =~ tr/|/ /; $cmd =~ s/\\s+$//;
      $path = "other" unless $path =~ m{^/Applications/YEN\\.app/Contents/Resources/(bin/yen|commands/core/[a-z-]+)$};
      printf $o "%.3f|%d|%s|%s|%s\\n", scalar(time), $p, join(",", @chain), $cmd, $path;
    }
    select(undef, undef, undef, 0.02);
  }' "${U}/watch.txt" ${KEPT_CLI_WAIT_SECONDS} > /dev/null 2>&1 &
w=$!
sleep 1
date +%s > "${U}/cd-at.txt"
${send(`cd ${UP_PROJECT}`)}
i=0
while [ $i -lt ${KEPT_CLI_WAIT_SECONDS - 10} ]; do
  if grep -q "|ide detect" "${U}/watch.txt" 2> /dev/null; then
    pids=$(grep "|ide detect" "${U}/watch.txt" | cut -d'|' -f2)
    alive=0; for p in $pids; do kill -0 "$p" 2> /dev/null && alive=1; done
    [ $alive -eq 0 ] && break
  fi
  sleep 1; i=$((i+1))
done
echo "detect_wait_seconds=$i"
sleep 1
${send("")}
sleep 2
rm -f "${U}/root.txt"
n=0
while [ $n -lt 3 ]; do
  ${send(`print -r -- "$$|$YEN_BIN_DIR|$YEN_PROJECT_ROOT" > ${U}/root.txt`)}
  j=0; while [ ! -s "${U}/root.txt" ] && [ $j -lt 10 ]; do sleep 1; j=$((j+1)); done
  if [ -s "${U}/root.txt" ] && [ "$(cut -d'|' -f3 "${U}/root.txt")" = "${UP_PROJECT}" ]; then break; fi
  ${send("")}
  sleep 3; n=$((n+1))
done
echo "cli_lib_sha256=$(shasum -a 256 "/Applications/YEN.app/${CLI_LIB}" | cut -d' ' -f1)"
kill "$w" 2> /dev/null || true
wait "$w" 2> /dev/null || true
if [ -s "${U}/root.txt" ]; then
  echo "root_pid=$(cut -d'|' -f1 "${U}/root.txt")"
  b=$(cut -d'|' -f2 "${U}/root.txt"); r=$(cut -d'|' -f3 "${U}/root.txt")
  case "$b" in /Applications/YEN.app/Contents/Resources/bin) echo "root_bin_dir=$b" ;; "") echo "root_bin_dir=empty" ;; *) echo "root_bin_dir=other" ;; esac
  case "$r" in "${UP_PROJECT}") echo "root_project=project" ;; "") echo "root_project=empty" ;; *) echo "root_project=other" ;; esac
else echo "root_pid=none"; fi
echo "root_tries=$n"
echo "watch_lines=$(wc -l < "${U}/watch.txt" | tr -d ' ')"
awk -F'|' -v sp="$spid" -v t0="$(cat "${U}/cd-at.txt")" '{ n = split($3, c, ","); under = "no"; for (k = 1; k <= n; k++) if (c[k] == sp) under = "yes"; printf "watch_%d=%s|%s|%.1f|%s\\n", NR, $4, under, $1 - t0, $5 }' "${U}/watch.txt"
echo "marker=up-kept-cli"
`;
}

/**
 * The live session's records and daemon-held text: the `.owner` lines, the
 * `.zmx` copy's name, the socket, the folder modes, and how many lines of the
 * session's history carry each marker.
 */
export function liveScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
${SESSION}
state() {
  if [ -L "$1" ]; then echo link
  elif [ -S "$1" ]; then echo socket
  elif [ ! -e "$1" ]; then echo absent
  else echo file; fi
}
echo "socket=$(state "$Z/$uuid")"
echo "socket_inode=$(stat -f %i "$Z/$uuid" 2> /dev/null || echo none)"
echo "rec_zmx=$(state "$Z/$uuid.zmx")"
echo "rec_owner=$(state "$Z/$uuid.owner")"
echo "rec_tty=$(state "$Z/$uuid.tty")"
echo "zmx_copy=$(basename -- "$B" | grep -Ex 'zmx-[0-9a-f]{16}' || echo none)"
echo "zmx_copy_sha256=$(shasum -a 256 "$B" 2> /dev/null | cut -d' ' -f1 || echo none)"
echo "owner_id=$(sed -n 1p "$Z/$uuid.owner" 2> /dev/null | grep -x com.yenchat.yen || echo other)"
echo "owner_path=$(sed -n 2p "$Z/$uuid.owner" 2> /dev/null | grep -x /Applications/YEN.app || echo other)"
echo "owner_pid=$(sed -n 3p "$Z/$uuid.owner" 2> /dev/null | grep -Ex '[0-9]+' || echo none)"
echo "dir_mode=$(stat -f %Lp "$Z" 2> /dev/null || echo none)"
echo "bin_mode=$(stat -f %Lp "$Z/bin" 2> /dev/null || echo none)"
echo "sockets=$(find "$Z" -maxdepth 1 -type s 2> /dev/null | wc -l | tr -d ' ')"
H="${UP_DIR}/history-${label}.txt"
if [ -x "$B" ] && [ -S "$Z/$uuid" ]; then
  env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" history "$uuid" > "$H" 2> /dev/null < /dev/null || true
else : > "$H"; fi
echo "history_bytes=$(stat -f %z "$H")"
echo "mark1_lines=$(grep -c '^UPG-MARK-1$' "$H" | tr -d ' ' || true)"
echo "mark2_lines=$(grep -c '^UPG-MARK-2$' "$H" | tr -d ' ' || true)"
echo "shell_pids=$(tr '\\n' ',' < "${UP_DIR}/shell-pids.txt" 2> /dev/null || echo none)"
echo "kept_pid=$spid"
echo "marker=up-live-${label}"
`;
}

/** The markers and shell PID line each typed marker command writes. */
export function markLine(n: 1 | 2): string {
	return `print -r -- UPG-MARK-${n}; print -r -- $$ >> ${UP_DIR}/shell-pids.txt`;
}

/** The custom icon state of the installed bundle: the `Icon\r` file and the Finder custom-icon flag. */
export function iconScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
I="/Applications/YEN.app/$(printf 'Icon\\r')"
if [ -f "$I" ]; then
  echo "icon_file=present"
  echo "icon_inode=$(stat -f %i "$I")"
  echo "icon_mtime=$(stat -f %m "$I")"
  echo "icon_rsrc_sha256=$(xattr -px com.apple.ResourceFork "$I" 2> /dev/null | tr -d ' \\n' | shasum -a 256 | cut -d' ' -f1)"
else echo "icon_file=absent"; fi
fi_hex=$(xattr -px com.apple.FinderInfo /Applications/YEN.app 2> /dev/null | tr -d ' \\n' || true)
echo "finder_info=\${fi_hex:-none}"
for k in CustomYENIcon CustomYENIcon2 CustomYENIconApplied CustomYENIconBuild; do
  t=$(defaults read-type com.yenchat.yen "$k" 2> /dev/null | sed 's/^Type is //' || true)
  v=$(defaults read com.yenchat.yen "$k" 2> /dev/null | shasum -a 256 | cut -d' ' -f1 || true)
  echo "pref_$k=\${t:-absent}|\${t:+$v}"
done
echo "marker=up-icon-${label}"
`;
}

/** Each key of the com.yenchat.yen export with its plist type and the digest of its `defaults read` text. */
export function prefKeysScript(label: string): string {
	need(LABEL.test(label), "label");
	const P = `${UP_DIR}/prefs-${label}.plist`;
	return `set -e
if defaults export com.yenchat.yen "${P}" 2> /dev/null; then
  plutil -p "${P}" | sed -n 's/^  "\\(.*\\)" => .*/\\1/p' | sort > "${UP_DIR}/prefkeys-${label}.txt"
  n=0
  while IFS= read -r k; do
    n=$((n+1))
    t=$(defaults read-type com.yenchat.yen "$k" 2> /dev/null | sed 's/^Type is //')
    echo "pk_$n=$t|$(defaults read com.yenchat.yen "$k" 2> /dev/null | shasum -a 256 | cut -d' ' -f1)|$k"
  done < "${UP_DIR}/prefkeys-${label}.txt"
  echo "pk_count=$n"
else echo "pk_count=0"; fi
echo "marker=up-prefs-${label}"
`;
}

/** The installed app's effective config (`+show-config`), kept in the run folder for the host to read. */
export function showConfigScript(label: string): string {
	need(LABEL.test(label), "label");
	const F = `${UP_DIR}/show-config-${label}.txt`;
	return `set -e
rc=0
YEN_CLI_SUPPORT_ACTIONS=1 perl -e 'alarm 30; exec @ARGV or exit 127' /Applications/YEN.app/Contents/MacOS/yen +show-config --no-pager > "${F}" 2> "${F}.err" < /dev/null || rc=$?
echo "show_config_exit=$rc"
echo "show_config_lines=$(wc -l < "${F}" | tr -d ' ')"
echo "marker=up-show-config-${label}"
`;
}

/** Wait until `prompts.txt` holds at least `lines` first-prompt lines; never fails on a timeout. */
export function promptWaitScript(label: string, lines: number): string {
	need(LABEL.test(label), "label");
	need(Number.isInteger(lines) && lines >= 1 && lines <= 20, "line count");
	return `set -e
i=0
while [ $i -lt 240 ]; do
  [ "$( [ -f "${UP_DIR}/prompts.txt" ] && wc -l < "${UP_DIR}/prompts.txt" | tr -d ' ' || echo 0)" -ge ${lines} ] && break
  sleep 0.5; i=$((i+1))
done
echo "prompt_wait_seconds=$((i / 2))"
echo "prompt_lines=$( [ -f "${UP_DIR}/prompts.txt" ] && wc -l < "${UP_DIR}/prompts.txt" | tr -d ' ' || echo 0)"
echo "last_term=$(tail -1 "${UP_DIR}/prompts.txt" 2> /dev/null | cut -d' ' -f2 || echo none)"
echo "marker=up-prompt-${label}"
`;
}

/**
 * Launch the installed app by path with `YEN_CONFIG_PATH` naming the run's
 * config file; no YEN process may run before. Records the pid as
 * `launchAppScript` does.
 */
export function launchWithConfigScript(index: number): string {
	need(Number.isInteger(index) && index >= 1 && index <= 9, "launch index");
	const S = SV_DIR;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_before=yes"; exit 1; fi
echo "app_before=no"
test -f "${S}/t0.txt" || date +%s > "${S}/t0.txt"
test -f "${ALT_CONFIG}"
open -a /Applications/YEN.app --env YEN_CONFIG_PATH="${ALT_CONFIG}" 2> "${S}/open-stderr-${index}.txt" && echo "open_exit=0" || echo "open_exit=$?"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
test -n "$pid"
echo "app_pid=$pid"
echo "$pid" > "${S}/app-pid.txt"
echo "marker=sv-launch-${index}"
`;
}

/** Keep the installed app in the Dock and restart the Dock, so the Dock tile plug-in reads the preferences. */
export function dockReadScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
defaults write com.apple.dock persistent-apps -array-add "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file:///Applications/YEN.app/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>"
launchctl kickstart -k "gui/$(id -u)/com.apple.Dock.agent"
echo "dock_restart=kickstart"
i=0; until pgrep -x Dock > /dev/null || [ $i -ge 30 ]; do sleep 1; i=$((i + 1)); done
sleep 10
echo "dock_running=$(pgrep -x Dock > /dev/null && echo yes || echo no)"
echo "marker=up-dock-${label}"
`;
}

/** The three negative controls of the fault run, each applied after the 1.313 snapshot and before the candidate launch. */
export const UPGRADE_FAULTS = [
	"ssh-byte",
	"pref-delete",
	"daemon-kill",
] as const;
export type UpgradeFault = (typeof UPGRADE_FAULTS)[number];
/** The fixture preference the pref fault deletes. */
export const FAULT_PREF = "com.yenchat.yen.paneStyle";

export function faultScript(
	fault: Exclude<UpgradeFault, "daemon-kill">,
): string {
	const body =
		fault === "ssh-byte"
			? `printf '\\n' >> "$HOME/.ssh/config"
echo "fault_size=$(stat -f %z "$HOME/.ssh/config")"`
			: `defaults delete com.yenchat.yen ${FAULT_PREF}
echo "fault_key=$(defaults read com.yenchat.yen ${FAULT_PREF} > /dev/null 2>&1 && echo present || echo absent)"`;
	return `set -e
${body}
echo "marker=up-fault-${fault}"
`;
}

/** The run folder, the survival folder and the snapshot output, as a gzipped tar on standard output, for local scratch only. */
export function collectUpgradeScript(labels: string[]): string {
	for (const l of labels) need(LABEL.test(l), "label");
	const R = RUN_DIR;
	const pairs = labels.slice(1).map((l, i) => [labels[i], l]);
	return `set -e
${pairs.map(([a, b]) => `osascript -l JavaScript "${R}/prefs-diff.js" "${R}/prefs-${a}" "${R}/prefs-${b}" > "${UP_DIR}/prefs-diff-${a}-${b}.txt" 2> /dev/null || echo '{"error":true}' > "${UP_DIR}/prefs-diff-${a}-${b}.txt"`).join("\n")}
t0=$(cat "${SV_DIR}/t0.txt" 2> /dev/null || echo 0)
{
  for d in ${HOME_MEDIA_DIRS.join(" ")}; do
    if [ -e "$HOME/$d" ]; then echo "dir $d $(( $(stat -f %B "$HOME/$d") - t0 ))"; else echo "dir $d absent"; fi
  done
  for f in "${SV_DIR}"/open-stderr-*.txt; do
    [ -e "$f" ] || continue
    n=$(basename "$f" .txt); echo "launch \${n#open-stderr-} $(( $(stat -f %B "$f") - t0 ))"
  done
} > "${UP_DIR}/home-media.txt"
log show --style syslog --info --start "$(date -r "$(cat "${SV_DIR}/t0.txt")" "+%Y-%m-%d %H:%M:%S")" --predicate 'process == "yen" OR subsystem BEGINSWITH "com.yenchat"' > "${UP_DIR}/app-log.txt" 2> /dev/null || true
tar -czf - -C "${R}" up sv out
`;
}

/** Whether a pid marker is a usable pid. */
export function isPid(value: string | undefined): boolean {
	return value !== undefined && PID.test(value);
}

/**
 * End the recorded app with a quit it handles (`quit.js`), only while the pid
 * still runs the installed executable; a quit that leaves it running after 40 s
 * is recorded and the pid is killed. For runs without a kept shell.
 */
export function quitAppScript(label: string): string {
	need(LABEL.test(label), "label");
	const S = SV_DIR;
	return `set -e
app=$(cat "${S}/app-pid.txt")
test "$(ps -o comm= -p "$app")" = "/Applications/YEN.app/Contents/MacOS/yen"
q=$(perl -e 'alarm 20; exec @ARGV' /usr/bin/osascript -l JavaScript "${S}/quit.js" "$app" 2> /dev/null || echo error)
echo "quit_request=$q"
i=0
while kill -0 "$app" 2> /dev/null && [ $i -lt 80 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$app" 2> /dev/null; then kill -KILL "$app"; echo "ended_by=quit-timeout-kill"; else echo "ended_by=quit"; echo "quit_seconds=$((i / 2))"; fi
sleep 3
echo "marker=up-quit-${label}"
`;
}

/** The digests of the staged builds' bundled CLI, so the kept shell's call can be named by build. */
export function cliPinsScript(): string {
	return `set -e
for k in release candidate; do
  f="${RUN_DIR}/stage/$k/YEN.app/${CLI_LIB}"
  if [ -f "$f" ]; then echo "cli_$k=$(shasum -a 256 "$f" | cut -d' ' -f1)"; else echo "cli_$k=none"; fi
done
echo "marker=up-cli-pins"
`;
}

/**
 * Run the bundled file browser once in the kept shell: type `browse`, wait for
 * a `yazi` process, type `q`, and wait for it to end.
 */
export function browseScript(): string {
	const send = (line: string) =>
		`printf '%s\\r' '${line}' | env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" send "$uuid" > /dev/null 2>&1 || echo "send_failed=1"`;
	return `set -e
${SESSION}
test -x "$B"
${send("browse")}
i=0; while ! pgrep -x yazi > /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "yazi_seen=$(pgrep -x yazi > /dev/null && echo yes || echo no)"
sleep 2
printf 'q' | env -u ZMX_SESSION ZMX_DIR="$Z" ZMX_DIR_MODE=0700 perl -e 'alarm 20; exec @ARGV or exit 127' "$B" send "$uuid" > /dev/null 2>&1 || echo "send_failed=1"
i=0; while pgrep -x yazi > /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "yazi_gone=$(pgrep -x yazi > /dev/null && echo no || echo yes)"
sleep 2
echo "marker=up-browse"
`;
}

/** The control clone's start, written where a first launch would write it; nothing is installed or launched. */
export function controlStartScript(): string {
	return `set -e
mkdir -p "${SV_DIR}"
date +%s > "${SV_DIR}/t0.txt"
echo "app_installed=$(test -e /Applications/YEN.app && echo yes || echo no)"
echo "yen_processes=$(pgrep -x yen | wc -l | tr -d ' ')"
echo "marker=up-control-start"
`;
}

/** The control clone: wait until `offset` seconds after the recorded start. */
export function controlWaitScript(label: string, offset: number): string {
	need(LABEL.test(label), "label");
	need(Number.isInteger(offset) && offset >= 0 && offset <= 900, "offset");
	return `set -e
t0=$(cat "${SV_DIR}/t0.txt")
d=$((t0 + ${offset} - $(date +%s)))
if [ "$d" -gt 0 ]; then sleep "$d"; fi
echo "wait_seconds=$d"
echo "marker=up-wait-${label}"
`;
}

const CONTROL_APP = /^[A-Za-z]{1,30}$/;
const LAUNCH_LABEL = /^launch([1-9])$/;

/**
 * The control clone's stand-in launch: open a system app that is not YEN by
 * name, record its pid, and write `open-stderr-<n>.txt` so the launch is timed
 * like a YEN launch.
 */
export function controlAppScript(label: string, app: string): string {
	const m = LAUNCH_LABEL.exec(label);
	need(m !== null, "launch label");
	need(CONTROL_APP.test(app), "app name");
	const S = SV_DIR;
	return `set -e
if pgrep -x yen > /dev/null; then echo "yen_running=yes"; exit 1; fi
open -a ${app} 2> "${S}/open-stderr-${m?.[1]}.txt" && echo "open_exit=0" || echo "open_exit=$?"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x ${app} | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
test -n "$pid"
echo "app_pid=$pid"
echo "$pid" > "${S}/control-app-pid.txt"
echo "marker=up-control-app-${label}"
`;
}

/** End the control app with a quit it handles (`quit.js`) by its recorded pid; after 40 s the pid is killed. */
export function controlAppQuitScript(label: string): string {
	need(LABEL.test(label), "label");
	const S = SV_DIR;
	return `set -e
app=$(cat "${S}/control-app-pid.txt")
kill -0 "$app"
q=$(perl -e 'alarm 20; exec @ARGV' /usr/bin/osascript -l JavaScript "${S}/quit.js" "$app" 2> /dev/null || echo error)
echo "quit_request=$q"
i=0
while kill -0 "$app" 2> /dev/null && [ $i -lt 80 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$app" 2> /dev/null; then kill -KILL "$app"; echo "ended_by=quit-timeout-kill"; else echo "ended_by=quit"; fi
sleep 3
echo "marker=up-control-quit-${label}"
`;
}
