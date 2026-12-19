// Why a session ends after a restart (`_docs/16-rebuild.md` → Shells,
// AppleScript and cycles in the guest): the steps of the `au-restarts` runs,
// as data.
//
// A run is the shell family's own list up to its first restart, then more
// restarts than the judged runs make, with no planned fault, and a copy of the
// zmx logs after each one. The logs record each client's connect and
// disconnect, each resize, a `kill` command and a shell that exited; they do
// not record the shell's exit status, the sender of a `kill` or a signal sent
// to the daemon. So the pane shells also write how they ended (`EXIT_HOOK`),
// and a poller writes the session processes every 0.1 s around each restart.
// The logs hold working directories and environment values, so they stay in
// the scratch folder. These runs are no part of the judged set and add no
// step to a judged list. The judged lists do carry the pane fragments
// (`sessionsRcFragment` and the others), so a change to a fragment changes the
// digests of the judged shell and script runs, and their records are taken
// again.
//
// Each run also opens one control pane after the cycles, whose shell sets no
// trap (`CONTROL_RC`): a loss in the control pane points at the app or the
// daemon, and a loss only in the trapped panes points at the harness.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import {
	AU_DIR,
	closing,
	endStep,
	type GuestStep,
	guestStepOf,
	restartSteps,
	STEPS,
	TERMINALS,
} from "./guest-auto";
import type { Seen } from "./guest-auto-check";
import { APP_PATH, RUN_DIR } from "./guest-run";
import { SE_DIR, ZMX_STATE } from "./guest-sessions";
import { type AppKind, type EndMethod, SV_DIR } from "./guest-survival";

export const RESTART_RUNS: Record<string, AppKind> = {
	"au-restarts-release": "release",
	"au-restarts-candidate": "candidate",
};

/** The file that leaves the clone, for scratch only. */
export const ZLOGS = "zlogs.tgz";
const LOGS = `${AU_DIR}/zlogs`;
const POLL = `${AU_DIR}/bin/rx-poll.sh`;
const POLL_PID = `${LOGS}/poll.pid`;
/** How long one poller writes; a restart by a timed-out quit takes about 45 s up to its sample. */
export const POLL_SECONDS = 50;

/** Twelve restarts, quit and kill in turn from a quit, as the judged list begins. */
export const DIAGNOSTIC_RESTARTS: EndMethod[] = Array.from(
	{ length: 12 },
	(_, i) => (i % 2 === 0 ? "quit" : "kill"),
);

/**
 * Appended to the pane `.zshrc`: each pane shell writes `exit status=<n>` at
 * its exit, and the signal before it for `SIGHUP` and `SIGTERM`. The outcome of
 * each stays zsh's own: `SIGHUP` is raised again and the shell exits with 1, and
 * an interactive zsh ignores `SIGTERM`. `SIGKILL` leaves no line, so a shell
 * that is gone with no line was killed by a signal no trap can see. The line
 * goes through `sysopen` and `syswrite`, one `write` each with no stdio and no
 * child process, because the two traps call it.
 */
export const EXIT_HOOK = `_yen_rx_put() {
  [[ -n \${_yen_se_dir-} ]] || return 0
  local fd
  sysopen -a -o creat -u fd "$_yen_se_dir/exit.txt" || return 0
  syswrite -o $fd "$1 at=$EPOCHREALTIME"$'\\n'
  exec {fd}>&-
}
_yen_rx_exit() { _yen_rx_put "exit status=$?"; }
typeset -ga zshexit_functions
zshexit_functions+=(_yen_rx_exit)
trap '_yen_rx_put signal=HUP; trap - HUP; kill -HUP $$' HUP
trap '_yen_rx_put signal=TERM' TERM
`;

/** The session processes (zsh, zmx, login and the app) with their wait channel every 0.1 s for POLL_SECONDS, written only when they change. */
export const POLL_SH = `out=$1; end=$(( $(date +%s) + ${POLL_SECONDS} )); prev=""
while [ "$(date +%s)" -lt "$end" ]; do
  snap=$(ps -axo pid=,ppid=,stat=,wchan=,args= | awk '$5 ~ /zsh|zmx|login|MacOS\\/yen$/')
  if [ "$snap" != "$prev" ]; then
    { perl -MTime::HiRes=time -e 'printf "t=%.2f\\n", time'; printf '%s\\n' "$snap"; } >> "$out"; prev=$snap
  fi
  sleep 0.1
done
`;

/** How long the control pane's `open -a` may take on the guest; 142 is its status when the alarm ends it. */
export const CONTROL_OPEN_SECONDS = 120;

/** The folder of the control pane. */
export const CONTROL_LABEL = "control";
const CONTROL_FILE = `${SE_DIR}/${CONTROL_LABEL}.txt`;

/**
 * Put before everything else in the pane `.zshrc`: a shell that starts in
 * `work/control` writes `control.txt` (`<pid> <ZMX_SESSION or none>`) once and
 * stops reading the file, so it sets no trap, no precmd function, no counter
 * and no exit hook.
 */
export const CONTROL_RC = `if [[ "$PWD" == "${SE_DIR}/work/${CONTROL_LABEL}" ]]; then
  print -r -- "$$ \${ZMX_SESSION:-none}" > "${CONTROL_FILE}.new" && command mv "${CONTROL_FILE}.new" "${CONTROL_FILE}"
  return 0
fi
`;

/** Put the control block first in the pane `.zshrc`, install the poller and, unless `hook` is false, the exit hook. */
export const hookScript = (hook = true): string => `set -e
{ cat <<'YEN_RX'
${CONTROL_RC.replace(/\n$/, "")}
YEN_RX
cat "$HOME/.zshrc"; } > "$HOME/.zshrc.new"
mv "$HOME/.zshrc.new" "$HOME/.zshrc"
${
	hook
		? `cat >> "$HOME/.zshrc" <<'YEN_RX'
${EXIT_HOOK.replace(/\n$/, "")}
YEN_RX
`
		: ""
}cat > "${POLL}" <<'YEN_RX'
${POLL_SH.replace(/\n$/, "")}
YEN_RX
/bin/zsh -n "$HOME/.zshrc"
/bin/sh -n "${POLL}"
echo "marker=au-restarts-hook"
`;

/** End the previous poller by its recorded PID, when that PID still runs the poller. */
const stopPoller = `if [ -f "${POLL_PID}" ]; then
  p=$(cat "${POLL_PID}")
  case "$(ps -o args= -p "$p" 2> /dev/null || true)" in *rx-poll.sh*) kill "$p" ;; esac
  rm -f "${POLL_PID}"
fi`;

/**
 * Copy every zmx log, each pane shell's `exit.txt` and `info.txt`, a
 * process list with wait channels (a pane shell's children are the lines
 * whose parent is its PID), any zsh crash report and the ReportCrash log
 * lines that name zsh in the last 15 minutes, as they are now; a log is
 * cumulative, so the last copy holds the whole run. With
 * `next`, start the poller for the restart that follows.
 */
export const logsScript = (tag: string, next?: number): string => `set -e
${stopPoller}
D="${LOGS}/${tag}"; mkdir -p "$D"
if [ -d "$HOME/${ZMX_STATE}/logs" ]; then cp -p "$HOME/${ZMX_STATE}/logs/"* "$D/" 2> /dev/null || true; fi
for d in "${SE_DIR}"/p/*; do
  [ -d "$d" ] || continue
  for f in exit info; do if [ -f "$d/$f.txt" ]; then cp -p "$d/$f.txt" "$D/$f-\${d##*/}.txt"; fi; done
done
ps -axo pid=,ppid=,stat=,wchan=,etime=,args= > "$D/ps.txt" 2> /dev/null || true
for r in "$HOME/Library/Logs/DiagnosticReports" /Library/Logs/DiagnosticReports; do
  for f in "$r"/zsh*; do if [ -f "$f" ]; then cp -p "$f" "$D/"; fi; done
done
/usr/bin/log show --style compact --last 15m --predicate 'process == "ReportCrash" AND eventMessage CONTAINS[c] "zsh"' > "$D/reportcrash.txt" 2> /dev/null || true
echo "reportcrash_lines=$(grep -c . "$D/reportcrash.txt" || true)"
echo "logs=$(ls "$D" | wc -l | tr -d ' ')"
echo "exits=$(ls "$D" | grep -c '^exit-' || true)"
echo "zsh_reports=$(ls "$D" | grep -c '^zsh' || true)"
${
	next === undefined
		? ""
		: `nohup /bin/sh "${POLL}" "${LOGS}/poll-r${next}.txt" > /dev/null 2>&1 < /dev/null &
echo $! > "${POLL_PID}"
`
}echo "marker=au-restarts-logs-${tag}"
`;

/**
 * Open the control pane through LaunchServices and wait for the line its shell
 * writes once, `<pid> <ZMX_SESSION or none>`. The run tells that session apart
 * by this file alone, since the shell keeps no files of its own, and adds it to
 * `sessions.txt` as `control <session> <pid> <daemon>`, so each later watch and
 * sample reads it beside the other sessions. A sample then records the shell's
 * and the daemon's PID, start and state, the session's clients, its socket and
 * its records, and no answer or counter, because the shell has no trap.
 * `open -a` runs under an alarm of CONTROL_OPEN_SECONDS on the guest and its
 * time and exit status are step values: 1.313 once answered after the
 * controller's SSH limit, and a slow answer must be a value, not a timeout.
 */
export const controlOpenScript = (): string => `set -e
mkdir -p "${SE_DIR}/work/${CONTROL_LABEL}"
/bin/rm -f "${CONTROL_FILE}"
t0=$(perl -MTime::HiRes=time -e 'printf "%.2f", time'); rc=0
perl -e 'alarm shift; exec @ARGV' ${CONTROL_OPEN_SECONDS} open -a "${APP_PATH}" "${SE_DIR}/work/${CONTROL_LABEL}" || rc=$?
echo "control_open_s=$(perl -MTime::HiRes=time -e "printf '%.2f', time - $t0")"
echo "control_open_rc=$rc"
[ "$rc" -ne 142 ] || echo "control_open_limit=reached"
i=0; while [ ! -s "${CONTROL_FILE}" ] && [ $i -lt 240 ]; do sleep 0.25; i=$((i+1)); done
if [ -s "${CONTROL_FILE}" ]; then
  read pid session < "${CONTROL_FILE}"
  echo "control_found=yes"
  daemon=$(ps -o ppid= -p "$pid" | tr -d ' ')
  ps -axww -o pid=,ppid=,lstart=,args= > "${SE_DIR}/ps-${CONTROL_LABEL}.txt"
  perl "${SV_DIR}/facts.pl" "${SE_DIR}/ps-${CONTROL_LABEL}.txt" 0 "$pid" "$daemon" "$session" "$(cat "${SV_DIR}/t0.txt")" | grep -e '^shell_' -e '^daemon_' | sed 's/^/${CONTROL_LABEL}./'
  echo "${CONTROL_LABEL} $session $pid $daemon" >> "${SE_DIR}/sessions.txt"
else echo "control_found=no"; fi
echo "marker=au-open-control"
`;

/**
 * What restart `i` did to the control pane: `kept` when its shell and daemon
 * are the recorded processes with their first starts and a client runs below
 * the new app, `lost` otherwise, and `none` when the run found no control pane.
 */
export function controlAfter(seen: Seen, i: number): "kept" | "lost" | "none" {
	const open = seen["au-open-control"];
	const look = seen[`se-sample-r${i}`];
	if (open?.control_found !== "yes" || !look) return "none";
	const was = (k: string) => open[`${CONTROL_LABEL}.${k}`];
	const now = (k: string) => look[`${CONTROL_LABEL}.${k}`];
	const same = (k: string) => now(k) !== undefined && now(k) === was(k);
	return now("shell_alive") === "yes" &&
		now("daemon_alive") === "yes" &&
		["shell_start", "daemon_pid", "daemon_start"].every(same) &&
		Number(now("clients_under_app")) > 0
		? "kept"
		: "lost";
}

export const readScript = (): string => `set -e
tar -czf "${RUN_DIR}/${ZLOGS}" -C "${AU_DIR}" zlogs
echo "zlogs_sha256=$(shasum -a 256 "${RUN_DIR}/${ZLOGS}" | cut -d' ' -f1)"
echo "marker=au-restarts-read"
`;

const firstRestart = STEPS.shell.findIndex((s) => s.name === "au-end-2");
if (firstRestart < 0) throw new Error("no first restart in the shell list");
const tools = STEPS.shell.findIndex((s) => s.name === "au-tools");
if (tools < 0 || tools > firstRestart)
	throw new Error("no au-tools step before the first restart");

/**
 * The cycles may take longer here than the judged limit: a launch that kept a
 * pane can open its cycle panes minutes late, and those launches are the ones
 * these runs need. The script is the judged one; only its limit differs.
 */
export const CYCLES_SECONDS = 3600;
const longCycles = (step: GuestStep): GuestStep =>
	step.name === "au-cycles" ? { ...step, seconds: CYCLES_SECONDS } : step;

export const RESTART_STEPS: GuestStep[] = [
	...STEPS.shell.slice(0, tools + 1),
	guestStepOf("au-restarts-hook", hookScript()),
	...STEPS.shell.slice(tools + 1, firstRestart).map(longCycles),
	guestStepOf("au-open-control", controlOpenScript()),
	guestStepOf("au-restarts-logs-r0", logsScript("r0", 1)),
	...DIAGNOSTIC_RESTARTS.flatMap((method, i) => [
		...restartSteps(method, i, false),
		guestStepOf(
			`au-restarts-logs-r${i + 1}`,
			logsScript(
				`r${i + 1}`,
				i + 1 < DIAGNOSTIC_RESTARTS.length ? i + 2 : undefined,
			),
		),
	]),
	endStep(DIAGNOSTIC_RESTARTS.length + 2, "quit"),
	guestStepOf("au-restarts-logs-end", logsScript("end")),
	guestStepOf("au-restarts-read", readScript(), 600),
	...closing(),
];

export const restartsDigest = (): string =>
	sha256(canonicalLine({ family: "restarts", steps: RESTART_STEPS }));

/**
 * The re-armed variant: before each restart by a quit, open a pane on a new
 * session and end that session with `yen sessions kill` while the app shows
 * it, as the remote case ends the `doomed` session, then wait past the undo
 * time and count the terminals the app keeps. It is not the judged path: the
 * judged runs reach a kept pane only by chance, once per run at most.
 */
export const REARM_RUNS: Record<string, AppKind> = {
	"au-rearm-release": "release",
	"au-rearm-candidate": "candidate",
};
const YEN_CLI = `${APP_PATH}/Contents/Resources/bin/yen`;

export const rearmScript = (n: number): string => `set -e
${TERMINALS}
l=rearm-${n}; mkdir -p "${SE_DIR}/work/$l"
open -a "${APP_PATH}" "${SE_DIR}/work/$l"
pid=""; i=0
while [ -z "$pid" ] && [ $i -lt 240 ]; do
  for d in "${SE_DIR}"/p/*; do
    if [ -f "$d/set.txt" ] && grep -qx "pwd=${SE_DIR}/work/$l" "$d/info.txt" 2> /dev/null && kill -0 "\${d##*/}" 2> /dev/null; then pid=\${d##*/}; fi
  done
  [ -n "$pid" ] || sleep 0.25; i=$((i+1))
done
echo "rearm_${n}.pane=$([ -n "$pid" ] && echo yes || echo no)"
if [ -n "$pid" ]; then
  i=0; while [ "$(wc -l < "${SE_DIR}/p/$pid/counter.txt")" -lt 2 ] && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
  id=$(cut -d' ' -f3 "${SE_DIR}/p/$pid/set.txt"); daemon=$(ps -o ppid= -p "$pid" | tr -d ' ')
  "${YEN_CLI}" sessions kill "$id" > /dev/null 2>&1 || echo "rearm_${n}.kill=failed"
  i=0; while kill -0 "$daemon" 2> /dev/null && [ $i -lt 60 ]; do sleep 0.25; i=$((i+1)); done
  echo "rearm_${n}.daemon=$(kill -0 "$daemon" 2> /dev/null && echo alive || echo gone)"
  sleep 9
  holds
  echo "rearm_${n}.held=$(list "${AU_DIR}/out/held.txt")"
  echo "rearm_${n}.kept=$(list "${AU_DIR}/out/kept.txt")"
fi
echo "marker=au-rearm-${n}"
`;

/** RESTART_STEPS with a re-arm before each of its diagnostic restarts that a quit ends. */
export const REARM_STEPS: GuestStep[] = RESTART_STEPS.flatMap((step) => {
	const m = /^au-end-(\d+)$/.exec(step.name);
	const n = m ? Number(m[1]) : 0;
	return n >= 2 && n <= DIAGNOSTIC_RESTARTS.length + 1 && step.ends === "quit"
		? [guestStepOf(`au-rearm-${n}`, rearmScript(n)), step]
		: [step];
});

export const rearmDigest = (): string =>
	sha256(canonicalLine({ family: "rearm", steps: REARM_STEPS }));

/**
 * RESTART_STEPS with the poller but without the exit hook. It tells whether the
 * hook lengthens the cycles: two candidate runs with the hook passed the judged
 * cycles limit and no run without it did.
 */
export const NOHOOK_RUNS: Record<string, AppKind> = {
	"au-nohook-candidate": "candidate",
};

export const NOHOOK_STEPS: GuestStep[] = RESTART_STEPS.map((step) =>
	step.name === "au-restarts-hook"
		? guestStepOf("au-restarts-hook", hookScript(false))
		: step,
);

export const nohookDigest = (): string =>
	sha256(canonicalLine({ family: "nohook", steps: NOHOOK_STEPS }));
