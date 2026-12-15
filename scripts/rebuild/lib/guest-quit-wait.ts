// What the app does while the quit after the cycles waits (`_docs/16-rebuild.md`
// → What the app does during the quit wait): the steps of the `au-quit-wait`
// runs, as data.
//
// A run is the shell family's own list up to the quit after the cycles. That
// quit sends the same request as the judged one, keeps its answer, and waits
// the same 30 s; before the request and at each tick of the wait it records a
// look in the judged form, the app's windows from the window server and a
// `sample` of the app. A sample or a window list that fails is recorded as
// failed, in the tool's words. These runs are no part of the judged ones: the
// samples and the record stay in the scratch folder.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import {
	AU_DIR,
	CYCLE,
	closing,
	type GuestStep,
	guestStepOf,
	STEPS,
} from "./guest-auto";
import type { Seen } from "./guest-auto-check";
import { RUN_DIR } from "./guest-run";
import { APP_EXECUTABLE, type AppKind, SV_DIR } from "./guest-survival";

export const QUIT_WAIT_RUNS: Record<string, AppKind> = {
	"au-quit-wait-release": "release",
	"au-quit-wait-candidate": "candidate",
};

export const QW_DIR = `${AU_DIR}/quit-wait`;
/** The samples and window errors that leave the clone, for scratch only. */
export const SAMPLES = "quit-wait.tgz";

/** The judged wait: 60 checks 0.5 s apart. */
export const QUIT_WAIT_SECONDS = 30;
/** The time between two snapshots of the wait. */
export const QUIT_WAIT_TICK = 5;
/**
 * How long one sample records, and the most one sample may take with its
 * symbols. In the guest the first sample of the app took 79 s, nearly all of
 * it before the tool finished sampling, and the next one 6 s.
 */
const SAMPLE_SECONDS = 1;
const SAMPLE_LIMIT = 120;
const LIST_LIMIT = 10;

/**
 * The app's windows as the window server lists them. `CGWindowListCopyWindowInfo`
 * needs no privacy grant; without Screen Recording it gives no window titles,
 * so a window is only `named` or `unnamed`. Each window is
 * `number_layer_onscreen_x,y,width,height_alpha_named`: fields joined by `:`
 * read as an IPv6 address to the record's privacy scan. A sheet or an alert is
 * a window of its own, on the app's layer or the modal panel layer.
 */
export const WINDOWS_JS = `ObjC.import("CoreGraphics");
function run(argv) {
  var pid = Number(argv[0]);
  var ref = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, $.kCGNullWindowID);
  if (!ref) return "";
  var all = ObjC.deepUnwrap(ObjC.castRefToObject(ref));
  if (!Array.isArray(all)) return "";
  var out = [];
  for (var w of all) {
    if (w.kCGWindowOwnerPID !== pid) continue;
    var b = w.kCGWindowBounds || {};
    out.push([w.kCGWindowNumber, w.kCGWindowLayer, w.kCGWindowIsOnscreen ? 1 : 0,
      [b.X, b.Y, b.Width, b.Height].map(function (x) { return Math.round(x || 0); }).join(","),
      w.kCGWindowAlpha, w.kCGWindowName ? "named" : "unnamed"].join("_"));
  }
  return "all=" + all.length + " n=" + out.length + (out.length ? " " + out.join(";") : "");
}`;

/**
 * `quit_wait <app pid> <dir> <limit seconds> <tick seconds>` asks the app to
 * quit, waits until it ends or the limit passes, and ends it by SIGKILL after
 * the limit. It needs `look` and `kept` of the cycles script.
 */
export const QUIT_WAIT = `qw_ms() { perl -MTime::HiRes=time -e "printf '%d', (time - $qw_t0) * 1000"; }
qw_alive() { kill -0 "$qw_app" 2> /dev/null; }
qw_why() { w=$(cat "$@" 2> /dev/null | sed '/^[[:space:]]*$/d' | head -1 | tr -c 'A-Za-z0-9 ._\\n-' '_' | cut -c1-80); echo "\${w:-no output}"; }
qw_asking() { ps -axo pid=,comm= | awk '{ n = $2; sub(/.*\\//, "", n) } n ~ /^(SecurityAgent|coreautha|DevToolsSecurity)$/ { print $1 " " n }' | sort; }
qw_sample() {
  f="$qw_dir/sample-$1.txt"
  if [ "$qw_asked" != none ]; then echo "sample_$1=skipped|0|asked by $qw_asked"; return; fi
  qw_asking > "$qw_dir/asking.txt"; rc=0
  perl -e 'alarm shift; exec @ARGV' ${SAMPLE_LIMIT} /usr/bin/sample "$qw_app" ${SAMPLE_SECONDS} -mayDie -file "$f" > "$qw_dir/sample.out" 2> "$qw_dir/sample.err" < /dev/null || rc=$?
  by=$(qw_asking | comm -13 "$qw_dir/asking.txt" - | cut -d' ' -f2 | sort -u | paste -s -d, -)
  if [ -n "$by" ]; then qw_asked=$by; echo "sample_$1=dialog|$rc|$by"
  elif [ -s "$f" ]; then echo "sample_$1=ok|$rc|$(wc -c < "$f" | tr -d ' ')|$(shasum -a 256 "$f" | cut -c1-12)"
  else echo "sample_$1=failed|$rc|$(qw_why "$qw_dir/sample.err" "$qw_dir/sample.out")"; fi
}
qw_windows() {
  rc=0; out=$(perl -e 'alarm shift; exec @ARGV' ${LIST_LIMIT} /usr/bin/osascript -l JavaScript "$qw_dir/windows.js" "$qw_app" 2> "$qw_dir/windows.err" < /dev/null) || rc=$?
  if [ $rc -eq 0 ] && [ -n "$out" ]; then echo "windows_$1=$(echo "$out" | head -1 | tr -c 'A-Za-z0-9 .,:;=_\\n-' '_')"
  else echo "windows_$1=failed|$rc|$(qw_why "$qw_dir/windows.err")"; fi
}
qw_snap() { echo "at_$1=$(qw_ms)"; look "look_$1"; qw_windows "$1"; qw_sample "$1"; }
qw_until() { while qw_alive && [ "$(qw_ms)" -lt "$1" ] && [ "$(qw_ms)" -lt "$qw_limit" ]; do sleep 0.2; done; }
quit_wait() {
  qw_app=$1; qw_dir=$2; qw_limit=$(($3 * 1000)); qw_tick=$(($4 * 1000)); qw_asked=none
  mkdir -p "$qw_dir"
  cat > "$qw_dir/windows.js" <<'YEN_QW_JS'
${WINDOWS_JS}
YEN_QW_JS
  qw_t0=$(perl -MTime::HiRes=time -e 'printf "%.3f", time')
  qw_snap pre; kept qw_pre
  qw_t0=$(perl -MTime::HiRes=time -e 'printf "%.3f", time')
  rc=0; q=$(perl -e 'alarm shift; exec @ARGV' 20 /usr/bin/osascript -l JavaScript "${SV_DIR}/quit.js" "$qw_app" 2> "$qw_dir/quit.err" < /dev/null) || rc=$?
  if [ $rc -eq 0 ] && [ -n "$q" ]; then echo "quit_request=$(echo "$q" | head -1 | tr -c 'A-Za-z0-9_\\n-' '_')"; else echo "quit_request=failed|$rc|$(qw_why "$qw_dir/quit.err")"; fi
  n=0
  while :; do
    qw_until $(((n + 1) * qw_tick))
    if ! qw_alive || [ "$(qw_ms)" -ge "$qw_limit" ]; then break; fi
    n=$((n + 1)); qw_snap "$n"
  done
  echo "snaps=$n"
  if qw_alive; then
    look look_end; kept qw_end
    kill -KILL "$qw_app" 2> /dev/null || true
    i=0; while qw_alive && [ $i -lt 20 ]; do sleep 0.1; i=$((i + 1)); done
    echo "ended_by=quit-timeout"
  else echo "ended_by=quit"; fi
  echo "quit_seconds=$(perl -MTime::HiRes=time -e "printf '%.1f', time - $qw_t0")"
}`;

/** The quit after the cycles, watched. */
export const quitWaitScript = (): string => `set -e
${CYCLE}
${QUIT_WAIT}
app=$(cat "${SV_DIR}/app-pid.txt")
if [ "$(ps -o comm= -p "$app" 2> /dev/null || true)" != "${APP_EXECUTABLE}" ]; then echo "ended_by=died"; else
  quit_wait "$app" "${QW_DIR}" ${QUIT_WAIT_SECONDS} ${QUIT_WAIT_TICK}
fi
sleep 3
echo "marker=au-quit-wait"
`;

/** Pack the samples and the tools' words for scratch. */
export const readScript = (): string => `set -e
mkdir -p "${QW_DIR}"
tar -czf "${RUN_DIR}/${SAMPLES}" -C "${QW_DIR}" .
echo "samples=$(ls "${QW_DIR}" | grep -c '^sample-' || true)"
echo "samples_sha256=$(shasum -a 256 "${RUN_DIR}/${SAMPLES}" | cut -d' ' -f1)"
echo "marker=au-quit-wait-read"
`;

const upTo = (name: string): GuestStep[] => {
	const at = STEPS.shell.findIndex((s) => s.name === name);
	if (at < 0) throw new Error(`no step ${name}`);
	return STEPS.shell.slice(0, at);
};

export const QUIT_WAIT_STEPS: GuestStep[] = [
	...upTo("au-end-2"),
	{ ...guestStepOf("au-quit-wait", quitWaitScript(), 600), ends: "quit" },
	guestStepOf("au-quit-wait-read", readScript(), 600),
	...closing(),
];

export const quitWaitDigest = (): string =>
	sha256(canonicalLine({ family: "quit-wait", steps: QUIT_WAIT_STEPS }));

export interface QuitWaitShows {
	held_first: "yes" | "no" | "unknown";
	ended_by: string;
	snaps: number;
	samples_ok: number;
	samples_failed: number;
	windows_ok: number;
	windows_failed: number;
}

const entries = (s: string): number =>
	s === "none" || s === "" ? 0 : s.split(",").length;

/** What one run shows: whether the launch held a terminal at the first look, how the quit ended, and what each snapshot kept. */
export function quitWaitShows(seen: Seen): QuitWaitShows {
	const cycles = seen["au-cycles"] ?? {};
	const wait = seen["au-quit-wait"] ?? {};
	const first = cycles.before_1;
	const sockets = Number(cycles["before.sockets"]);
	const held_first =
		first === undefined || Number.isNaN(sockets)
			? "unknown"
			: entries(first.split("|")[1] ?? "") > sockets
				? "yes"
				: "no";
	const outcomes = (kind: string) =>
		Object.entries(wait)
			.filter(([k]) => k.startsWith(`${kind}_`))
			.map(([, v]) => v);
	const ok = (kind: string) =>
		outcomes(kind).filter((v) => !/^(failed|dialog|skipped)\|/.test(v)).length;
	return {
		held_first,
		ended_by: wait.ended_by ?? "none",
		snaps: Number(wait.snaps ?? 0),
		samples_ok: ok("sample"),
		samples_failed: outcomes("sample").length - ok("sample"),
		windows_ok: ok("windows"),
		windows_failed: outcomes("windows").length - ok("windows"),
	};
}
