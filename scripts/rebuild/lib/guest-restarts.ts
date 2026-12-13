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
// the scratch folder. These runs are no part of the judged set, and the judged
// list and its digest stay as they are.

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
import { APP_PATH, RUN_DIR } from "./guest-run";
import { SE_DIR, ZMX_STATE } from "./guest-sessions";
import type { AppKind, EndMethod } from "./guest-survival";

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
 * that is gone with no line was killed by a signal no trap can see.
 */
export const EXIT_HOOK = `_yen_rx_put() { [[ -n \${_yen_se_dir-} ]] && print -r -- "$1 at=$EPOCHREALTIME" >> "$_yen_se_dir/exit.txt"; }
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

/** Install the poller and, unless `hook` is false, the exit hook. */
export const hookScript = (hook = true): string => `set -e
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
