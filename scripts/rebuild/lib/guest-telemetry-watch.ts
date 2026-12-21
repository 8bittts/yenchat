// The one-hour telemetry watch of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest,
// EPV-no-account-no-telemetry): a pushed verify copy with Sparkle checks and
// persistent sessions off, one pane whose `.zshrc` types a shell line every
// 5 s (the pane run's feeder), and the privacy run's tracker on the copy in
// one-minute chunks. After each chunk the watch prints one reading with the
// guest clock: listeners, remote ends of a class the privacy run does not
// allow, whether the copy is alive, and the number of samples. Only counts and
// classes leave the guest. No key, mouse or clipboard event is sent, no dialog
// is answered, and the copy ends by SIGTERM to its recorded pid.
//
// EPV-discovery-on-request rides the same hour. The launch passes
// YEN_TAILSCALE_BIN, the discovery's test hook (`TailscaleDiscovery.cliPath`,
// read before `candidatePaths`), with `open --env`, as 99's launches pass
// theirs; it names a stand-in in the run folder that logs each run with its
// arguments and its parent, and reports a running Tailscale with no peers.
// The pane's first line checks that the variable reached the copy, which is
// the only way the pane can have it; the control's pane then runs the stand-in
// once as the copy would. The end counts the runs after the copy is gone.

import { ZSHRC } from "./guest-pane-contracts";
import { UPDATE_HOST } from "./guest-privacy";
import { TRACK_PL } from "./guest-privacy-tools";
import { RUN_DIR } from "./guest-run";

export const TW_DIR = `${RUN_DIR}/tw`;
export const TW_APP = `${TW_DIR}/apps/YENVerify.app`;
export const TW_DOMAIN = "com.yenchat.yenverify";
export const TW_RECORDS = "rebuild/guest/telemetry-watch";
export const TW_TAILSCALE = `${TW_DIR}/bin/tailscale`;
export const TW_TAILSCALE_LOG = `${TW_DIR}/out/tailscale-runs.log`;

/** The watch the row asks for, the length of one tracker chunk, and the slack a gap between readings may add. */
export const HOUR_SECONDS = 3600;
export const CHUNK_SECONDS = 60;
export const GAP_SLACK_SECONDS = 30;

/** The candidate watches the hour; the control is a short watch, which must fail the hour by its length. */
export const TW_RUNS: Record<string, { control: boolean; seconds: number }> = {
	"tw-candidate": { control: false, seconds: HOUR_SECONDS },
	"tw-control": { control: true, seconds: 300 },
};

/** A remote end of one of these classes is not a broken rule, as in the privacy run. */
const ALLOWED = ["apple", "loopback", "update-host"];

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/** The lines the pane types, one every 5 s, for longer than the watch. */
export function shellLines(seconds: number): string[] {
	need(Number.isInteger(seconds) && seconds > 0, "watch length");
	const n = Math.ceil(seconds / 5) + 24;
	return Array.from(
		{ length: n },
		(_, i) =>
			`print -r -- "pv-terminal-text-${i + 1}"; ls "$PC" > /dev/null; sleep 5`,
	);
}

/**
 * The stand-in Tailscale CLI: one log line per run with its arguments, the
 * TAILSCALE_BE_CLI the copy adds, and the parent's name; then the status JSON
 * TailscaleDiscovery.parseStatus reads as a running Tailscale with no peers
 * (TailscaleDiscoveryTests.runningWithNoPeersListsNone). The log sits beside
 * its own folder, so the stand-in runs the same anywhere.
 */
export const STAND_IN = `#!/bin/sh
L="\${0%/bin/tailscale}/out/tailscale-runs.log"
p=$(ps -o comm= -p "$PPID" 2> /dev/null || true)
printf 'run|%s|be_cli=%s|parent=%s\\n' "$*" "\${TAILSCALE_BE_CLI:-}" "\${p##*/}" >> "$L"
printf '%s\\n' '{"BackendState":"Running","Self":{"ID":"nSelf","UserID":1,"OS":"macOS"},"Peer":null}'
`;

/** The pane's first line: whether the copy's environment carries the stand-in; the control's pane then runs it once, as the copy's discovery would. */
export function probeLine(control: boolean): string {
	const run = control
		? ' TAILSCALE_BE_CLI=1 "$YEN_TAILSCALE_BIN" status --json > /dev/null;'
		: "";
	return `if [[ "$YEN_TAILSCALE_BIN" == "${TW_TAILSCALE}" && -x "$YEN_TAILSCALE_BIN" ]]; then print -r -- yes > "$PC/out/tailscale-wired";${run} else print -r -- no > "$PC/out/tailscale-wired"; fi`;
}

/** Every line the pane types: the probe, then the shell lines of the watch. */
export function paneLines(run: string): string[] {
	const plan = TW_RUNS[run];
	if (!plan) throw new Error(`no run ${run}`);
	return [probeLine(plan.control), ...shellLines(plan.seconds)];
}

const heredoc = (path: string, text: string, tag: string) => {
	need(!text.split("\n").includes(tag), "file text");
	return `cat > "${path}" <<'${tag}'\n${text.replace(/\n$/, "")}\n${tag}\n`;
};

function toolsScript(run: string): string {
	return `set -e
test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.zshenv"
if ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
mkdir -p "${TW_DIR}/job" "${TW_DIR}/out" "${TW_DIR}/apps" "${TW_DIR}/work/use" "${TW_DIR}/bin"
printf 'export PC="%s"\\n' "${TW_DIR}" > "$HOME/.zshenv"
${heredoc("$HOME/.zshrc", ZSHRC, "YEN_TW_FILE")}${heredoc(`${TW_DIR}/job/use.lines`, paneLines(run).join("\n"), "YEN_TW_FILE")}${heredoc(TW_TAILSCALE, STAND_IN, "YEN_TW_FILE")}chmod 755 "${TW_TAILSCALE}"
if [ -x "${TW_TAILSCALE}" ] && /bin/sh -n "${TW_TAILSCALE}"; then echo "stand_in=ready"; else echo "reason=the Tailscale stand-in is not an executable sh script"; exit 1; fi
: > "${TW_TAILSCALE_LOG}"
${heredoc(`${TW_DIR}/track.pl`, TRACK_PL, "YEN_TW_FILE")}/bin/zsh -n "$HOME/.zshrc"; /bin/zsh -n "${TW_DIR}/job/use.lines"
perl -c "${TW_DIR}/track.pl" 2> /dev/null
: > "${TW_DIR}/classes.txt"
dscacheutil -q host -a name ${UPDATE_HOST} | sed -n 's/^ip.*_address: /update-host /p' >> "${TW_DIR}/classes.txt"
echo "update_addresses=$(grep -c '^update-host ' "${TW_DIR}/classes.txt" || true)"
echo "marker=tw-tools"
`;
}

function appScript(sha: string): string {
	need(/^[0-9a-f]{64}$/.test(sha), "digest");
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}"
tar -xzf app.tgz -C "${TW_DIR}/apps"
codesign --verify --deep --strict "${TW_APP}"
echo "verify_id=$(defaults read "${TW_APP}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${TW_APP}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${TW_APP}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${TW_APP}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "marker=tw-app"
`;
}

const LAUNCH = `set -e
if pgrep -x yenverify > /dev/null; then echo "app_before=yes"; exit 1; fi
C="$HOME/Library/Application Support/${TW_DOMAIN}"
mkdir -p "$C"
printf '%s\\n' 'macos-dock-drop-behavior = new-window' 'window-save-state = never' 'confirm-close-surface = false' > "$C/config.yen"
defaults write ${TW_DOMAIN} SUEnableAutomaticChecks -bool false
defaults write ${TW_DOMAIN} com.yenchat.yen.persistentSessions -bool false
open --env YEN_TAILSCALE_BIN=${TW_TAILSCALE} -a "${TW_APP}" "${TW_DIR}/work/use"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x yenverify | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
test -n "$pid"
echo "$pid" > "${TW_DIR}/out/app-pid"
echo "marker=tw-launch"
`;

/** One tracker chunk after another until the guest clock passes the watch's end; a reading after each chunk, and none after the copy has died. */
function watchScript(seconds: number): string {
	return `TW="${TW_DIR}"
pid=$(cat "$TW/out/app-pid")
start=$(date +%s)
echo "watch_start=$start"
end=$((start + ${seconds}))
k=0
while [ "$(date +%s)" -lt "$end" ]; do
  k=$((k+1))
  c="$TW/out/chunk-$k.txt"
  perl "$TW/track.pl" "$pid" ${CHUNK_SECONDS} 1 "$TW/out/chunk-$k" "$TW/classes.txt" "${TW_APP}" > "$c" 2> /dev/null || true
  l=$(sed -n 's/^listener_count=//p' "$c")
  b=$(grep -E '^remote_[0-9]+=' "$c" | grep -vcE '[|](${ALLOWED.join("|")})$' || true)
  a=$(sed -n 's/^alive_at_end=//p' "$c")
  s=$(sed -n 's/^samples=//p' "$c")
  echo "reading_$k=$(date +%s)|\${l:-none}|$b|\${a:-none}|\${s:-0}"
  [ "$a" = yes ] || break
done
echo "marker=tw-watch"
`;
}

const END = `pid=$(cat "${TW_DIR}/out/app-pid")
kill -TERM "$pid" 2> /dev/null || true
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended=no"; else echo "ended=yes"; fi
w="${TW_DIR}/out/tailscale-wired"
if [ -f "$w" ]; then echo "tailscale_wired=$(cat "$w")"; else echo "tailscale_wired=none"; fi
t="${TW_TAILSCALE_LOG}"
if [ -f "$t" ]; then
  echo "tailscale_runs=$(grep -c '^run|' "$t" || true)"
  echo "tailscale_app_runs=$(grep -c '|parent=yenverify$' "$t" || true)"
else
  echo "tailscale_runs=none"; echo "tailscale_app_runs=none"
fi
echo "marker=tw-end"
`;

export interface WatchStep {
	name: string;
	script: string;
	seconds: number;
}

/** The run's steps after identify and the push of the copy. */
export function watchSteps(appSha: string, run: string): WatchStep[] {
	const plan = TW_RUNS[run];
	if (!plan) throw new Error(`no run ${run}`);
	return [
		{ name: "tw-tools", script: toolsScript(run), seconds: 120 },
		{ name: "tw-app", script: appScript(appSha), seconds: 300 },
		{ name: "tw-launch", script: LAUNCH, seconds: 120 },
		{
			name: "tw-watch",
			script: watchScript(plan.seconds),
			seconds: plan.seconds + 900,
		},
		{ name: "tw-end", script: END, seconds: 120 },
	];
}

// ---- the record and its judgment ----

export interface Reading {
	t: number;
	listeners: string;
	broken: string;
	alive: string;
	samples: number;
}

export interface WatchRecord {
	id: string;
	control: boolean;
	copy: { commit: string; version: string; exe_sha256: string };
	watch: { start: number | null; readings: (Reading | null)[] };
	steps: Record<string, Record<string, string>>;
}

const READING = /^(\d+)\|(none|\d+)\|(\d+)\|(yes|no|none)\|(\d+)$/;

/** The watch's start and its readings in order; a reading of another shape is null. */
export function readingsOf(kv: Record<string, string>): WatchRecord["watch"] {
	const start = /^\d+$/.test(kv.watch_start ?? "")
		? Number(kv.watch_start)
		: null;
	const readings = Object.keys(kv)
		.filter((k) => /^reading_\d+$/.test(k))
		.sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
		.map((k) => {
			const m = READING.exec(kv[k] ?? "");
			return m
				? {
						t: Number(m[1]),
						listeners: m[2] as string,
						broken: m[3] as string,
						alive: m[4] as string,
						samples: Number(m[5]),
					}
				: null;
		});
	return { start, readings };
}

/** The watch's length and its longest gap, from its start through each reading. */
function spanOf(w: WatchRecord["watch"]): { span: number; gap: number } | null {
	if (w.start === null || w.readings.length === 0) return null;
	if (w.readings.some((r) => r === null)) return null;
	let last = w.start;
	let gap = 0;
	for (const r of w.readings as Reading[]) {
		gap = Math.max(gap, r.t - last);
		last = r.t;
	}
	return { span: last - w.start, gap };
}

export interface WatchFact {
	fact: string;
	holds: boolean;
	observed: string;
}

const COUNT = /^\d+$/;

/** The stand-in's run count after the copy ended, null when the record has none, and whether the copy carried the stand-in. */
function discoveryOf(r: WatchRecord): {
	runs: number | null;
	app: string;
	wired: string;
} {
	const end = r.steps["tw-end"] ?? {};
	const runs = end.tailscale_runs ?? "";
	return {
		runs: COUNT.test(runs) ? Number(runs) : null,
		app: end.tailscale_app_runs ?? "none",
		wired: end.tailscale_wired ?? "none",
	};
}

export function judgeWatch(r: WatchRecord): WatchFact[] {
	const s = spanOf(r.watch);
	const d = discoveryOf(r);
	const readings = r.watch.readings.filter((x): x is Reading => x !== null);
	const clean = readings.filter(
		(x) =>
			x.listeners === "0" &&
			x.broken === "0" &&
			x.alive === "yes" &&
			x.samples > 0,
	);
	return [
		{
			fact: "watch-hour",
			holds:
				s !== null &&
				s.span >= HOUR_SECONDS &&
				s.gap <= CHUNK_SECONDS + GAP_SLACK_SECONDS,
			observed:
				s === null
					? `no well-formed readings (${r.watch.readings.length})`
					: `span ${s.span} s, readings ${readings.length}, longest gap ${s.gap} s`,
		},
		{
			fact: "no-telemetry",
			holds: readings.length > 0 && clean.length === r.watch.readings.length,
			observed: `clean readings ${clean.length} of ${r.watch.readings.length}`,
		},
		{
			fact: "no-discovery",
			holds: d.wired === "yes" && d.runs === 0,
			observed: `stand-in runs ${d.runs ?? "none"} (${d.app} with the copy as parent), stand-in in the copy's environment: ${d.wired}`,
		},
	];
}

/** Why a record does not stand: a wrong run, another commit, a copy not ended by SIGTERM, or a control that fails the hour for another reason than its length. */
export function watchFindings(r: WatchRecord, commit: string): string[] {
	const plan = TW_RUNS[r.id];
	if (!plan) return [`${r.id}: no such run`];
	const out: string[] = [];
	if (r.control !== plan.control)
		out.push(`${r.id}: the control mark is wrong`);
	if (r.copy.commit !== commit)
		out.push(
			`${r.id}: the copy carries commit ${r.copy.commit}, not ${commit}`,
		);
	if (r.steps["tw-end"]?.ended !== "yes")
		out.push(`${r.id}: the copy did not end by SIGTERM`);
	const d = discoveryOf(r);
	if (d.runs === null)
		out.push(`${r.id}: the record has no stand-in run count`);
	if (d.wired !== "yes")
		out.push(
			`${r.id}: the Tailscale stand-in did not reach the copy's environment`,
		);
	if (
		plan.control &&
		judgeWatch(r).find((f) => f.fact === "no-discovery")?.holds
	)
		out.push(`${r.id}: the control's stand-in recorded no run`);
	if (plan.control) {
		const s = spanOf(r.watch);
		const byLength =
			s !== null &&
			s.span < HOUR_SECONDS &&
			s.gap <= CHUNK_SECONDS + GAP_SLACK_SECONDS;
		if (!byLength)
			out.push(`${r.id}: the control does not fail watch-hour by its length`);
	}
	return out;
}
