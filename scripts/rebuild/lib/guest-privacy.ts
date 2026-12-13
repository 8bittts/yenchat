// The plan and the guest side of the privacy and reliability run
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest). One clone
// holds the pinned 1.313 release and the candidate; each goes through the same
// launches, file snapshot, SSH host-key cases and restart cycles. Each script
// runs inside the guest through `limactl shell ... /bin/sh -s` and prints
// `key=value` markers.
//
// The plan is data, and its digest is in the record, so a record of another
// plan is refused.

import { createHash } from "node:crypto";
import { canonicalJson } from "../../lib/rebuild-data";
import {
	APP_EXE,
	APPS,
	type App,
	BUNDLED_CLI,
	normalizePath,
} from "./guest-cli";
import { paneWake } from "./guest-pane-wake";
import {
	CONTROL_PL,
	FILES_PL,
	LEFT_PL,
	LOAD_PL,
	TRACK_PL,
} from "./guest-privacy-tools";
import { APP_PATH, RUN_DIR } from "./guest-run";

export { APPS, type App };
export const PRIVACY_KIND = "guest-privacy";
export const PV_DIR = `${RUN_DIR}/pv`;

/** How long each watched launch must live, and how often its sockets are sampled. */
export const WATCH_SECONDS = 60;
export const SAMPLE_EVERY_SECONDS = 1;
/** The fewest samples a watched launch may have; `lsof` itself takes time. */
export const MIN_SAMPLES = 20;
/** The controls are watched for a few samples. */
export const CONTROL_SECONDS = 6;
export const MIN_CONTROL_SAMPLES = 2;
/** The restart cycles: how many, how long each app lives under the load, and how the recorded PID ends. */
export const CYCLES = 20;
export const CYCLE_SECONDS = 8;
export const MIN_CYCLE_SAMPLES = 2;
export const cycleEnd = (n: number): EndBy => (n % 2 === 1 ? "term" : "kill");
/** The longest the load's last progress line may lie behind the end of the watch. */
export const LOAD_STALL_SECONDS = 2;
/** The time an ended app's processes get before the ones left behind are counted. */
export const LEFT_GRACE_SECONDS = 5;
/** The page the offline probe asks for: Apple's plain connectivity page. */
export const PROBE_HOST = "captive.apple.com";
export const PROBE_URL = `http://${PROBE_HOST}/hotspot-detect.html`;
/** The host of the update feed (`feedURLString` in UpdateDelegate.swift); the sampler only resolves it. */
export const UPDATE_HOST = "yen.chat";

export type EndBy = "term" | "kill";

/** The preferences each kind of launch starts with; an empty list is a home YEN never ran in. */
export const LAUNCH_PREFS = {
	default: [],
	sessions: [
		["SUEnableAutomaticChecks", false],
		["com.yenchat.yen.persistentSessions", true],
	],
	offline: [],
	cycle: [
		["SUEnableAutomaticChecks", false],
		["com.yenchat.yen.persistentSessions", false],
	],
} as const satisfies Record<string, readonly (readonly [string, boolean])[]>;

export const LAUNCHES = ["default", "sessions", "offline"] as const;
export type LaunchId = (typeof LAUNCHES)[number];
export const cycleId = (n: number) => `cycle-${String(n).padStart(2, "0")}`;
export const CYCLE_IDS = Array.from({ length: CYCLES }, (_, i) =>
	cycleId(i + 1),
);

/** The host-key cases: the CLI command, the key `known_hosts` holds for the server, and what the CLI must do. */
export const SSH_CASES = [
	{ id: "list-trusted", verb: "list", key_state: "trusted", exit: 0 },
	{ id: "list-unknown", verb: "list", key_state: "unknown", exit: 11 },
	{ id: "list-changed", verb: "list", key_state: "changed", exit: 15 },
	{ id: "attach-unknown", verb: "attach", key_state: "unknown", exit: 11 },
	{ id: "attach-changed", verb: "attach", key_state: "changed", exit: 15 },
] as const;
export type SshCase = (typeof SSH_CASES)[number];
const SSH_SESSION = "00000000-0000-4000-8000-000000000242";
const SSH_LIMIT_SECONDS = 60;

/** The clauses of the box this run leaves open, and why each one is. */
export const LEFT_OPEN: Record<string, string> = {
	"clipboard authorization":
		"needs a person or a synthetic event, and no run may read a clipboard",
	"lost input": "needs typed input, which no run may post",
	"sleep and wake": "the guest host's power state may not change",
	"window resize": "needs a person or a synthetic event",
	"network activity of the opt-in features at run time":
		"each one needs a person, an account, another Mac or a request to an outside service; the callers are listed from source",
	"reconnect and restart with persistent sessions on":
		"the session runs own that subject; the cycles here run with sessions off",
};

export function planSha256(): string {
	return createHash("sha256")
		.update(
			canonicalJson({
				apps: APPS,
				control: [CONTROL_SECONDS, MIN_CONTROL_SAMPLES],
				cycle: [CYCLES, CYCLE_SECONDS, MIN_CYCLE_SAMPLES, LEFT_GRACE_SECONDS],
				cycle_ends: CYCLE_IDS.map((_, i) => cycleEnd(i + 1)),
				launches: LAUNCHES,
				left_open: LEFT_OPEN,
				load_stall: LOAD_STALL_SECONDS,
				prefs: LAUNCH_PREFS,
				probe: PROBE_URL,
				ssh: SSH_CASES,
				tools: [CONTROL_PL, FILES_PL, LEFT_PL, LOAD_PL, TRACK_PL],
				watch: [WATCH_SECONDS, SAMPLE_EVERY_SECONDS, MIN_SAMPLES],
			}),
		)
		.digest("hex");
}

// ---- guest scripts ----

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}
const needApp = (app: App) =>
	need((APPS as readonly string[]).includes(app), "app");

const write = (path: string, text: string, tag: string) =>
	`cat > "${path}" <<'${tag}'\n${text}\n${tag}\n`;

const DARWIN = `DARWIN="$(dirname "$(getconf DARWIN_USER_DIR)")"; export DARWIN`;
const NOW = `perl -MTime::HiRes=time -e 'printf "%.2f", time'`;

/**
 * The pane shell's fragment. Its precmd function runs once per shell: it
 * writes the first prompt (`<label> <pid> <epoch>`) and, while the load flag
 * exists, runs the load in the foreground. `SIGUSR1` makes the shell itself
 * take the detect step of the app's integration again with 1.313's next
 * `mktemp` name already taken (`detectProbe`); a build with random names asks
 * for another name. The trap counts the request and wakes the line editor
 * (`paneWake`): the detect forks and writes, so `_yen_pv_work` takes it from
 * the line editor, on the wake or from `_yen_pv_beat`, which `sched` runs once
 * a second. The snapshot step relies on the pane being at its prompt; a pane
 * that runs the load answers once the load ends.
 */
export function privacyRcFragment(dir = PV_DIR): string {
	need(/^\/[A-Za-z0-9._/-]+$/.test(dir), "folder");
	const wake = paneWake("pv", `${dir}/wake-$$`);
	return `_yen_pv_start() {
  precmd_functions=(\${precmd_functions:#_yen_pv_start})
  zmodload zsh/datetime zsh/system zsh/sched || return
${wake.setup}  sched +1 _yen_pv_beat
  local label; label=$(<"${dir}/label")
  print -r -- "$label $sysparams[pid] $EPOCHREALTIME" >> "${dir}/prompts.txt"
  [[ -e "${dir}/load" ]] && /usr/bin/perl "${dir}/load.pl" "${dir}/load-$label.txt"
}
typeset -gi _yen_pv_asked=0 _yen_pv_done=0 _yen_pv_pend=1 _yen_pv_wake=-1
TRAPUSR1() { (( ++_yen_pv_asked )); _yen_pv_nudge; return 0; }
_yen_pv_beat() {
  sched +1 _yen_pv_beat
  _yen_pv_work
}
${wake.functions}_yen_pv_work() {
  if (( _yen_pv_done < _yen_pv_asked )); then
    _yen_pv_done=$_yen_pv_asked
    _yen_pv_detect
  fi
  return 0
}
_yen_pv_detect() {
  local first="$_YEN_IDE_DETECT_FILE" out="${dir}/detect.txt"
  local taken="\${_YEN_IDE_DETECT_PREFIX}-$((_YEN_IDE_DETECT_SEQ + 1)).XXXXXX.env"
  {
    print -r -- "first_name=\${first:t}"
    [[ "\${first:h}/" == "$(getconf DARWIN_USER_TEMP_DIR)" || "\${first:h}" == "$(getconf DARWIN_USER_TEMP_DIR)" ]] && print -r -- "first_folder=per-user" || print -r -- "first_folder=other"
    print -r -- "first_mode=$(/usr/bin/stat -f %04Lp "$first" 2> /dev/null)"
    : > "$taken"
    _yen_ide_start_detect
    print -r -- "taken_name=\${taken:t}"
    print -r -- "second_name=\${_YEN_IDE_DETECT_FILE:t}"
    print -r -- "second_mode=$(/usr/bin/stat -f %04Lp "$_YEN_IDE_DETECT_FILE" 2> /dev/null)"
    command rm -f -- "$taken"
    print -r -- "done=yes"
  } > "$out"
}
typeset -ga precmd_functions
precmd_functions+=(_yen_pv_start)
`;
}

/** Add the current addresses of the two known hosts to the sampler's classes; they stay in the clone. */
const RESOLVE = `{ dscacheutil -q host -a name ${UPDATE_HOST} | sed -n 's/^ip.*_address: /update-host /p'; dscacheutil -q host -a name ${PROBE_HOST} | sed -n 's/^ip.*_address: /apple /p'; } >> "${PV_DIR}/classes.txt"`;

/** The folders only this app's processes run from. */
const OWN = `"${APP_PATH}/" "$HOME/.local/state/yen/"`;

/** Install the programs, the checkout's CLI wrapper and the pane fragment, and resolve the update host for the sampler's classes. */
export function toolsScript(): string {
	return `set -e
test -x "${RUN_DIR}/cli/yen-cli/bin/yen"
mkdir -p "${PV_DIR}/clibin" "${PV_DIR}/out"
${write(`${PV_DIR}/track.pl`, TRACK_PL, "YEN_PL")}
${write(`${PV_DIR}/left.pl`, LEFT_PL, "YEN_PL")}
${write(`${PV_DIR}/files.pl`, FILES_PL, "YEN_PL")}
${write(`${PV_DIR}/control.pl`, CONTROL_PL, "YEN_PL")}
${write(`${PV_DIR}/load.pl`, LOAD_PL, "YEN_PL")}
cat > "${PV_DIR}/clibin/yen" <<'YEN_WRAP'
#!/bin/sh
exec "${RUN_DIR}/cli/yen-cli/bin/yen" "$@"
YEN_WRAP
chmod 755 "${PV_DIR}/clibin/yen"
printf '%s\\n' 'export YEN_BIN_DIR="${PV_DIR}/clibin"' >> "$HOME/.zshrc"
cat >> "$HOME/.zshrc" <<'YEN_RC'
${privacyRcFragment()}YEN_RC
: > "${PV_DIR}/classes.txt"
${RESOLVE}
echo "update_addresses=$(grep -c '^update-host ' "${PV_DIR}/classes.txt" || true)"
echo "apple_addresses=$(grep -c '^apple ' "${PV_DIR}/classes.txt" || true)"
for f in track left files control load; do perl -c "${PV_DIR}/$f.pl" 2> /dev/null; done
echo "programs=5"
echo "marker=pv-tools"
`;
}

/** The positive controls, sampled by the same tracker as the apps; only the recorded processes are ended. */
export function controlScript(app: App): string {
	needApp(app);
	const O = `${PV_DIR}/out/control-${app}`;
	return `set -e
test ! -e "${O}.sock"
perl "${PV_DIR}/control.pl" "${O}.sock" ${PROBE_HOST} > "${O}.ready" 2> /dev/null < /dev/null &
ctl=$!
i=0; while ! grep -q ready "${O}.ready" && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
grep -q ready "${O}.ready"
perl "${PV_DIR}/track.pl" "$ctl" ${CONTROL_SECONDS} ${SAMPLE_EVERY_SECONDS} "${O}" "${PV_DIR}/classes.txt"
perl "${PV_DIR}/left.pl" "${O}.tree" end
echo "marker=pv-control-${app}"
`;
}

const APP_STATE = [
	"Library/Application Support/com.yenchat.yen",
	"Library/Saved Application State/com.yenchat.yen.savedState",
	"Library/Caches/com.yenchat.yen",
	"Library/HTTPStorages/com.yenchat.yen",
	".local/state/yen",
	".cache/yen",
];

type LaunchKind = keyof typeof LAUNCH_PREFS;
const kindOf = (id: string): LaunchKind =>
	CYCLE_IDS.includes(id) ? "cycle" : (id as LaunchId);

/** Remove the state of earlier launches in this clone and write the launch's preferences. The cycles take one reset, before the first, so what each one leaves adds up. */
export function resetScript(app: App, id: string): string {
	needApp(app);
	const prefs = LAUNCH_PREFS[kindOf(id)];
	need(prefs !== undefined, "launch");
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
${DARWIN}
${APP_STATE.map((p) => `test ! -e "$HOME/${p}" || /bin/rm -R "$HOME/${p}"`).join("\n")}
for d in .local/state .local .cache; do rmdir "$HOME/$d" 2> /dev/null || true; done
find "$DARWIN/T" /private/tmp -maxdepth 1 -name 'yen*' -user "$(id -u)" | while IFS= read -r f; do /bin/rm -R "$f"; done
defaults delete com.yenchat.yen > /dev/null 2>&1 || true
${prefs.map(([k, v]) => `defaults write com.yenchat.yen ${k} -bool ${v}`).join("\n")}
echo "pref_keys=$(defaults read com.yenchat.yen 2> /dev/null | grep -c ' = ' | tr -d ' ')"
echo "temp_files=$(find "$DARWIN/T" /private/tmp -maxdepth 1 -name 'yen*' | wc -l | tr -d ' ')"
echo "marker=pv-reset-${app}-${id}"
`;
}

/** The app's temporary files by name, after a launch. */
const TEMP_LIST = `{ find "$DARWIN/T" -maxdepth 1 -name 'yen*' | sed "s|^$DARWIN/|DARWIN/|"; find /private/tmp -maxdepth 1 -name 'yen*' | sed 's|^/private/tmp/|TMP/|'; } | sort > "$O.temp.txt"
echo "temp_count=$(wc -l < "$O.temp.txt" | tr -d ' ')"
awk '{ printf "temp_%d=%s\\n", NR, $0 }' "$O.temp.txt"`;

const CRASHES = `crashes() { find "$HOME/.local/state/yen/crash" -type f 2> /dev/null | wc -l | tr -d ' '; }
ips() { find "$HOME/Library/Logs/DiagnosticReports" -type f 2> /dev/null | wc -l | tr -d ' '; }
installers() { pgrep -f 'Install Command Line Developer Tools' | wc -l | tr -d ' '; }`;

/** A file another user can read, made beside the snapshot: one that misses it proves nothing. */
const FILE_CONTROL = "/private/tmp/yen-pv-control";
export const FILE_CONTROL_PATH = "TMP/yen-pv-control";

/** While the app still runs: the file snapshot, then the detect step of the recorded pane shell. */
const SNAPSHOT = `test ! -e "${FILE_CONTROL}"; (umask 022; : > "${FILE_CONTROL}")
perl "${PV_DIR}/files.pl" "$O.marker"
/bin/rm "${FILE_CONTROL}"
spid=$(awk -v l="$label" '$1 == l { print $2; exit }' "${PV_DIR}/prompts.txt")
if [ -n "$spid" ] && ps -o comm= -p "$spid" | grep -q zsh; then
  : > "${PV_DIR}/detect.txt"
  kill -USR1 "$spid"
  i=0; while ! grep -q '^done=yes' "${PV_DIR}/detect.txt" && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
  sed 's/^/detect_/' "${PV_DIR}/detect.txt"
fi`;

const LOAD_FACTS = `L="${PV_DIR}/load-$label.txt"
if [ -s "$L" ]; then
  echo "load_points=$(wc -l < "$L" | tr -d ' ')"
  tail -1 "$L" | awk -v e="$watched" '{ printf "load_lines=%d\\nload_age=%.1f\\n", $2, e - $1 }'
else echo "load_points=0"; fi`;

/**
 * Launch the installed app by path, follow it and its processes for the
 * declared time, read its first prompt, end it by the recorded PID and list
 * what it left behind. The processes left behind are ended by their recorded
 * PID and start, so the next launch starts with none of them.
 */
export function launchScript(app: App, id: string): string {
	needApp(app);
	const kind = kindOf(id);
	need(kind in LAUNCH_PREFS, "launch");
	const cycle = kind === "cycle";
	const end = cycle ? cycleEnd(CYCLE_IDS.indexOf(id) + 1) : "term";
	const seconds = cycle ? CYCLE_SECONDS : WATCH_SECONDS;
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
${DARWIN}
${CRASHES}
O="${PV_DIR}/out/${app}-${id}"; label="${app}-${id}"
echo "$label" > "${PV_DIR}/label"
${cycle ? `: > "${PV_DIR}/load"` : `test ! -e "${PV_DIR}/load" || /bin/rm "${PV_DIR}/load"`}
: > "$O.marker"; sleep 1
${id === "offline" ? "" : RESOLVE}
echo "own_before=$(ps -axww -o comm= | grep -c -e "^${APP_PATH}/" -e "^$HOME/.local/state/yen/" || true)"
c0=$(crashes); i0=$(ips); d0=$(installers)
echo "exe_sha256=$(shasum -a 256 "${APP_EXE}" | cut -d' ' -f1)"
t0=$(${NOW})
open -a "${APP_PATH}" 2> "$O.open-err.txt" && echo "open_exit=0" || echo "open_exit=$?"
pid=""; i=0
while [ -z "$pid" ] && [ $i -lt 150 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.2; i=$((i+1)); done
if [ -z "$pid" ]; then echo "pid_found=no"; else
echo "pid_found=yes"
echo "app_count=$(pgrep -x yen | wc -l | tr -d ' ')"
echo "from_installed=$( [ "$(ps -o comm= -p "$pid")" = "${APP_EXE}" ] && echo yes || echo no)"
perl "${PV_DIR}/track.pl" "$pid" ${seconds} ${SAMPLE_EVERY_SECONDS} "$O" "${PV_DIR}/classes.txt" ${OWN}
watched=$(${NOW})
echo "rss_kib=$(ps -o rss= -p "$pid" | tr -d ' ' || true)"
awk -v l="$label" -v t="$t0" '$1 == l && !n++ { printf "prompt_seconds=%.1f\\n", $3 - t } END { print "prompts=" n + 0 }' "${PV_DIR}/prompts.txt" 2> /dev/null || echo "prompts=0"
${cycle ? LOAD_FACTS : ""}
${id === "sessions" ? SNAPSHOT : ""}
if [ "$(ps -o comm= -p "$pid" || true)" = "${APP_EXE}" ]; then
  kill -${end === "term" ? "TERM" : "KILL"} "$pid"
  i=0; while kill -0 "$pid" 2> /dev/null && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
  if kill -0 "$pid" 2> /dev/null; then kill -KILL "$pid"; echo "ended_by=${end}-timeout"; else echo "ended_by=${end}"; fi
else echo "ended_by=died"; fi
sleep ${LEFT_GRACE_SECONDS}
perl "${PV_DIR}/left.pl" "$O.tree" list
${TEMP_LIST}
perl "${PV_DIR}/left.pl" "$O.tree" end
fi
echo "crash_new=$(( $(crashes) - c0 ))"
echo "ips_new=$(( $(ips) - i0 ))"
echo "installer_new=$(( $(installers) - d0 ))"
echo "marker=pv-launch-${app}-${id}"
`;
}

/** One request for the connectivity page: `<curl exit>|<HTTP status>`. */
const PROBE = (key: string) =>
	`r=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "${PROBE_URL}") && s=0 || s=$?; echo "${key}=$s|$r"`;

/**
 * The offline launch runs detached from the SSH session, because taking the
 * route away may end it. It asks for the page, removes the default route,
 * asks again, runs the launch, asks again, and always puts the route back.
 * `networkOff` and `networkOn` change only the guest's own network service.
 */
export function offlineStartScript(app: App): string {
	needApp(app);
	const F = `${PV_DIR}/offline-${app}`;
	return `set -e
test ! -e "${F}.txt"
${write(`${F}-launch.sh`, launchScript(app, "offline"), "YEN_LAUNCH")}
cat > "${F}.sh" <<'YEN_OFFLINE'
svc=$(networksetup -listallnetworkservices | sed -n 2p)
ifc=$(route -n get default | awk '/interface:/ { print $2 }')
ip=$(ipconfig getifaddr "$ifc"); mask=$(ipconfig getoption "$ifc" subnet_mask)
on() { networksetup -setdhcp "$svc" > /dev/null 2>&1; }
trap on EXIT
route_state() { route -n get default 2> /dev/null | grep -q 'gateway:' && echo yes || echo no; }
echo "route_before=$(route_state)"
${PROBE("probe_before")}
networksetup -setmanual "$svc" "$ip" "$mask" "" > /dev/null 2>&1; echo "route_off_exit=$?"
sleep 5
echo "route_during=$(route_state)"
${PROBE("probe_during")}
/bin/sh "${F}-launch.sh" | grep -v '^marker='
echo "route_end=$(route_state)"
${PROBE("probe_end")}
on; echo "route_on_exit=$?"
i=0; while [ "$(route_state)" = no ] && [ $i -lt 60 ]; do sleep 1; i=$((i+1)); done
sleep 3
echo "route_after=$(route_state)"
${PROBE("probe_after")}
echo "offline_done=yes"
YEN_OFFLINE
nohup /bin/sh "${F}.sh" > "${F}.txt" 2> "${F}.err" < /dev/null &
echo "marker=pv-offline-start-${app}"
`;
}

/** Wait for the detached offline launch and print its markers. */
export function offlineResultScript(app: App): string {
	needApp(app);
	const F = `${PV_DIR}/offline-${app}.txt`;
	return `set -e
i=0; while ! grep -q '^offline_done=yes' "${F}" && [ $i -lt 240 ]; do sleep 1; i=$((i+1)); done
grep -q '^offline_done=yes' "${F}"
cat "${F}"
echo "marker=pv-launch-${app}-offline"
`;
}

/**
 * A loopback SSH server as the guest's user on a high port, with keys made in
 * the clone, and a `Host` entry for it in the clone's own ssh configuration.
 * Remote Login and the system's sshd stay as they are. The entry names the
 * port and the sign-in key only: host-key checking and the known-hosts file
 * stay ssh's defaults.
 */
export function sshServerScript(): string {
	const S = `${PV_DIR}/ssh`;
	return `set -e
mkdir -m 700 "${S}"
for k in host other client; do ssh-keygen -q -t ed25519 -N '' -C pv -f "${S}/$k"; done
cp "${S}/client.pub" "${S}/authorized"
sshd_pid=""
for port in 42422 42423 42424 42425; do
  printf '%s\\n' "Port $port" "ListenAddress 127.0.0.1" "HostKey ${S}/host" "AuthorizedKeysFile ${S}/authorized" "PidFile ${S}/pid" "UsePAM no" "StrictModes no" "PasswordAuthentication no" "KbdInteractiveAuthentication no" "LogLevel VERBOSE" > "${S}/sshd_config"
  if /usr/sbin/sshd -f "${S}/sshd_config" -E "${S}/log"; then sleep 1; sshd_pid=$(cat "${S}/pid" 2> /dev/null || true); [ -z "$sshd_pid" ] || break; fi
done
test -n "$sshd_pid"
echo "$port" > "${S}/port"
mkdir -p -m 700 "$HOME/.ssh"
echo "known_hosts_before=$(test -e "$HOME/.ssh/known_hosts" && echo yes || echo no)"
echo "config_before=$(test -e "$HOME/.ssh/config" && echo yes || echo no)"
printf '%s\\n' "Host yen-loop" "  HostName 127.0.0.1" "  Port $port" "  IdentityFile ${S}/client" "  IdentitiesOnly yes" >> "$HOME/.ssh/config"
chmod 600 "$HOME/.ssh/config"
echo "server_owner=$( [ "$(ps -o uid= -p "$sshd_pid" | tr -d ' ')" = "$(id -u)" ] && echo self || echo other)"
echo "marker=pv-ssh-server"
`;
}

/**
 * Each host-key case with the installed app's own CLI, no terminal and an
 * empty standard input. The marker holds the exit status, whether
 * `known_hosts` kept its digest, the connections and sign-ins the server
 * logged during the case, whether a trust question was printed, and which of
 * the CLI's two refusals it printed.
 */
export function sshCasesScript(app: App): string {
	needApp(app);
	const S = `${PV_DIR}/ssh`;
	const cases = SSH_CASES.map((c) => {
		const args =
			c.verb === "list"
				? "list --porcelain --host yen-loop"
				: `attach --host yen-loop ${SSH_SESSION}`;
		return `run ${c.id.replace("-", "_")} ${c.key_state} sessions ${args}`;
	});
	return `set -e
K="$HOME/.ssh/known_hosts"; port=$(cat "${S}/port")
kill -0 "$(cat "${S}/pid")"
echo "exe_sha256=$(shasum -a 256 "${APP_EXE}" | cut -d' ' -f1)"
echo "terminal=$( (: < /dev/tty) 2> /dev/null && echo yes || echo no)"
count() { grep -c "$1" "${S}/log" || true; }
run() {
  id=$1; key=$2; shift 2
  case $key in
    trusted) echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "${S}/host.pub")" > "$K" ;;
    changed) echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "${S}/other.pub")" > "$K" ;;
    unknown) echo "unrelated.invalid $(cut -d' ' -f1,2 "${S}/other.pub")" > "$K" ;;
  esac
  chmod 600 "$K"
  k0=$(shasum -a 256 "$K"); c0=$(count 'Connection from'); a0=$(count 'Accepted publickey')
  perl -e 'alarm shift; exec @ARGV' ${SSH_LIMIT_SECONDS} "${BUNDLED_CLI}" "$@" < /dev/null > "${S}/out" 2> "${S}/err" && s=0 || s=$?
  same=$( [ "$k0" = "$(shasum -a 256 "$K")" ] && echo yes || echo no)
  asked=$(cat "${S}/out" "${S}/err" | grep -q 'continue connecting' && echo yes || echo no)
  said=none
  if grep -q 'needs its host key confirmed' "${S}/err"; then said=unknown; fi
  if grep -q 'has changed; YEN will not connect' "${S}/err"; then said=changed; fi
  echo "ssh_$id=$s|$same|$(( $(count 'Connection from') - c0 ))|$(( $(count 'Accepted publickey') - a0 ))|$asked|$said"
}
${cases.join("\n")}
echo "marker=pv-ssh-${app}"
`;
}

/** End the loopback server by its recorded PID. */
export function sshStopScript(): string {
	return `set -e
p=$(cat "${PV_DIR}/ssh/pid")
kill "$p"
i=0; while kill -0 "$p" 2> /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "server_gone=$(kill -0 "$p" 2> /dev/null && echo no || echo yes)"
echo "marker=pv-ssh-stop"
`;
}

// ---- host-side parsing ----

export interface ProcessSeen {
	name: string;
	owner: string;
	/** Whether `lsof` listed an open file of it; it lists none of another user's process. */
	sampled: boolean;
	/** How many of them ran at the end of the watch. */
	at_end: number;
}
export interface Listener {
	name: string;
	proto: string;
	scope: string;
}
export interface RemoteEnd {
	name: string;
	proto: string;
	class: string;
}
export interface Watch {
	alive_seconds: number;
	alive_at_end: boolean;
	samples: number;
	processes: ProcessSeen[];
	listeners: Listener[];
	remotes: RemoteEnd[];
	/** The Unix sockets with a path, as `name|path`. */
	unix: string[];
}

export interface Launch extends Watch {
	/** The app's processes that already ran before the launch. */
	own_before: number;
	pid_found: boolean;
	exe_sha256: string;
	from_installed: boolean;
	/** The seconds from `open` to the pane's first prompt, or null when there was none. */
	prompt_seconds: number | null;
	ended_by: string;
	crash_new: number;
	ips_new: number;
	installer_new: number;
	/** The recorded processes that still ran LEFT_GRACE_SECONDS after the app ended, as `name|count`. */
	left: string[];
	left_after_end: number;
	/** The app's entries in the two temporary folders, normalized and counted as found. */
	temp: string[];
	/** The app's resident memory at the end of the watch: a fact, never compared. */
	rss_kib: number | null;
}

export interface Cycle extends Launch {
	end: EndBy;
	load: { points: number; lines: number; age_seconds: number };
}

export interface FileFact {
	path: string;
	type: string;
	mode: string;
	owner: string;
	group: string;
	/** Whether another local user may read or write it, from the modes of it and of each folder above it. */
	read: boolean;
	write: boolean;
	acl: boolean;
}

export interface DetectFacts {
	first_name: string;
	first_folder: string;
	first_mode: string;
	second_name: string;
	second_mode: string;
}

export interface SshResult {
	exit: number;
	known_hosts_same: boolean;
	connections: number;
	sign_ins: number;
	asked: boolean;
	said: string;
}

export interface Probe {
	exit: number;
	status: number;
}
export interface Offline {
	route: { before: string; during: string; end: string; after: string };
	probes: { before: Probe; during: Probe; end: Probe; after: Probe };
}

type KV = Map<string, string>;

function integer(kv: KV, key: string): number {
	const raw = kv.get(key);
	if (raw === undefined || !/^-?\d+$/.test(raw))
		throw new Error(`no ${key} marker`);
	return Number(raw);
}

/** The numbered `<prefix>_<n>` values of a counted list; a missing one throws. */
export function listOf(kv: KV, prefix: string): string[] {
	return Array.from({ length: integer(kv, `${prefix}_count`) }, (_, i) => {
		const v = kv.get(`${prefix}_${i + 1}`);
		if (v === undefined) throw new Error(`${prefix} ${i + 1} missing`);
		return v;
	});
}

function fields(line: string, count: number): string[] {
	const p = line.split("|");
	if (p.length < count) throw new Error("a malformed marker");
	return [...p.slice(0, count - 1), p.slice(count - 1).join("|")];
}

/** A run's path with its PIDs, digests and UUIDs made general; a process id in a detect name is one too. */
export const generalPath = (path: string) =>
	normalizePath(path)
		.replace(/(yen-ide-detect-)\d+/, "$1<n>")
		.replace(/(yen-detect-)\d+/, "$1<n>")
		.replace(/(yen-(?:ls|remote|web-command)\.)[A-Za-z0-9]+/, "$1<r>");

const unique = (list: string[]) => [...new Set(list)].sort();

export function watchOf(kv: KV): Watch {
	return {
		alive_seconds: integer(kv, "alive_seconds"),
		alive_at_end: kv.get("alive_at_end") === "yes",
		samples: integer(kv, "samples"),
		processes: listOf(kv, "proc").map((l) => {
			const [name, owner, sampled, end] = fields(l, 4) as [
				string,
				string,
				string,
				string,
			];
			return {
				name: generalPath(name),
				owner,
				sampled: sampled === "yes",
				at_end: Number(end),
			};
		}),
		listeners: listOf(kv, "listener").map((l) => {
			const [name, proto, scope] = fields(l, 3) as [string, string, string];
			return { name: generalPath(name), proto, scope };
		}),
		remotes: listOf(kv, "remote").map((l) => {
			const [name, proto, cls] = fields(l, 3) as [string, string, string];
			return { name: generalPath(name), proto, class: cls };
		}),
		unix: unique(listOf(kv, "unix").map(generalPath)),
	};
}

const NO_WATCH: Watch = {
	alive_seconds: 0,
	alive_at_end: false,
	samples: 0,
	processes: [],
	listeners: [],
	remotes: [],
	unix: [],
};

export function launchOf(kv: KV): Launch {
	const found = kv.get("pid_found") === "yes";
	const rss = kv.get("rss_kib");
	const prompt = kv.get("prompt_seconds");
	return {
		...(found ? watchOf(kv) : NO_WATCH),
		own_before: integer(kv, "own_before"),
		pid_found: found,
		exe_sha256: kv.get("exe_sha256") ?? "",
		from_installed: kv.get("from_installed") === "yes",
		prompt_seconds: prompt === undefined ? null : Number(prompt),
		ended_by: kv.get("ended_by") ?? "none",
		crash_new: integer(kv, "crash_new"),
		ips_new: integer(kv, "ips_new"),
		installer_new: integer(kv, "installer_new"),
		left: found ? listOf(kv, "left").map(generalPath) : [],
		left_after_end: found ? integer(kv, "left_after_end") : 0,
		temp: found ? listOf(kv, "temp").map(generalPath).sort() : [],
		rss_kib: rss && /^\d+$/.test(rss) ? Number(rss) : null,
	};
}

export function cycleOf(kv: KV, n: number): Cycle {
	const points = kv.has("load_points") ? integer(kv, "load_points") : 0;
	return {
		...launchOf(kv),
		end: cycleEnd(n),
		load: {
			points,
			lines: points > 0 ? integer(kv, "load_lines") : 0,
			age_seconds: points > 0 ? Number(kv.get("load_age")) : 0,
		},
	};
}

/** The file snapshot, one entry per normalized path; entries of one path that disagree keep the weakest facts. */
export function filesOf(kv: KV): FileFact[] {
	const by = new Map<string, FileFact>();
	for (const line of listOf(kv, "file")) {
		const [type, mode, owner, group, read, write, acl, raw] = fields(
			line,
			8,
		) as [string, string, string, string, string, string, string, string];
		const path = generalPath(raw);
		const f: FileFact = {
			path,
			type,
			mode,
			owner,
			group,
			read: read === "yes",
			write: write === "yes",
			acl: acl === "yes",
		};
		const old = by.get(path);
		by.set(path, old ? weakest(old, f) : f);
	}
	return [...by.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** The snapshot without the run's own control file, and that file. */
export function snapshotOf(kv: KV): {
	files: FileFact[];
	control: FileFact | null;
} {
	const all = filesOf(kv);
	return {
		files: all.filter((f) => f.path !== FILE_CONTROL_PATH),
		control: all.find((f) => f.path === FILE_CONTROL_PATH) ?? null,
	};
}

function weakest(a: FileFact, b: FileFact): FileFact {
	const mode = (parseInt(a.mode, 8) | parseInt(b.mode, 8)).toString(8);
	return {
		...a,
		mode: mode.padStart(4, "0"),
		owner: a.owner === b.owner ? a.owner : "mixed",
		group: a.group === b.group ? a.group : "mixed",
		read: a.read || b.read,
		write: a.write || b.write,
		acl: a.acl || b.acl,
	};
}

export function detectOf(kv: KV): DetectFacts | null {
	if (kv.get("detect_done") !== "yes") return null;
	const text = (k: string) => kv.get(`detect_${k}`) ?? "";
	return {
		first_name: generalPath(text("first_name")),
		first_folder: text("first_folder"),
		first_mode: text("first_mode"),
		second_name: generalPath(text("second_name")),
		second_mode: text("second_mode"),
	};
}

export function sshOf(kv: KV): Record<string, SshResult> {
	return Object.fromEntries(
		SSH_CASES.map((c) => {
			const raw = kv.get(`ssh_${c.id.replace("-", "_")}`);
			if (raw === undefined) throw new Error(`no result for ${c.id}`);
			const [exit, same, connections, signIns, asked, said] = fields(
				raw,
				6,
			) as [string, string, string, string, string, string];
			return [
				c.id,
				{
					exit: Number(exit),
					known_hosts_same: same === "yes",
					connections: Number(connections),
					sign_ins: Number(signIns),
					asked: asked === "yes",
					said,
				},
			];
		}),
	);
}

export function offlineOf(kv: KV): Offline {
	const probe = (k: string): Probe => {
		const [exit, status] = fields(kv.get(`probe_${k}`) ?? "", 2);
		return { exit: Number(exit), status: Number(status) };
	};
	const route = (k: string) => kv.get(`route_${k}`) ?? "none";
	return {
		route: {
			before: route("before"),
			during: route("during"),
			end: route("end"),
			after: route("after"),
		},
		probes: {
			before: probe("before"),
			during: probe("during"),
			end: probe("end"),
			after: probe("after"),
		},
	};
}
