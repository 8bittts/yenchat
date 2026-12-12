// Which object keeps a closed pane (`_docs/16-rebuild.md` → Who keeps a closed
// pane): the steps of the `au-holders` runs, as data.
//
// A run is the shell family's own list up to its cycles, then the same cycles
// with a memory graph of the app at each settled count and one after the next
// pane. `leaks` and `heap` belong to the base system. They run only on a
// process that the run started, save no contents, and the run stops at the
// first refusal or dialog. These runs are no part of the four judged ones.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import {
	AU_DIR,
	CYCLE,
	CYCLES,
	closing,
	endStep,
	type GuestStep,
	guestStepOf,
	STEPS,
} from "./guest-auto";
import { RUN_DIR } from "./guest-run";
import { APP_EXECUTABLE, type AppKind, SV_DIR } from "./guest-survival";

export const HOLDER_RUNS: Record<string, AppKind> = {
	"au-holders-release": "release",
	"au-holders-candidate": "candidate",
};

export const HOLD_DIR = `${AU_DIR}/holders`;
/** The files that leave the clone, for scratch only. */
export const TRACES = "traces.txt";
export const GRAPHS = "graphs.tgz";

/** The longest one graph may take before the run stops. */
const GRAPH_SECONDS = 180;
const TRACE_SECONDS = 180;
const TRACE_BYTES = 4_000_000;
/** The time between two graphs of one kept pane. */
const AGAIN_SECONDS = 30;

/**
 * Save a graph of one process. It is `saved`, `refused`, `dialog` (a program
 * that asks the user started meanwhile), `timeout` or `failed`. Nothing answers
 * a dialog: the tool is ended and the clone is deleted.
 */
export const GRAPH = `H="${HOLD_DIR}"; mkdir -p "$H"
asking() { ps -axo pid=,comm= | awk '{ n = $2; sub(/.*\\//, "", n) } n ~ /^(SecurityAgent|coreautha|DevToolsSecurity)$/ { print $1 " " n }' | sort; }
asked() { asking | comm -13 "$H/asking.txt" - | cut -d' ' -f2 | sort -u | paste -s -d, -; }
graph() {
  asking > "$H/asking.txt"; outcome=none; i=0
  /usr/bin/leaks --quiet --noContent --outputGraph="$H/$1.memgraph" "$2" > "$H/$1.txt" 2>&1 < /dev/null &
  tool=$!
  while [ "$outcome" = none ]; do
    sleep 1; i=$((i+1)); runs=no; if kill -0 "$tool" 2> /dev/null; then runs=yes; fi
    if [ -n "$(asked)" ]; then outcome=dialog
    elif [ $runs = no ]; then outcome=ended
    elif [ $i -ge ${GRAPH_SECONDS} ]; then outcome=timeout; fi
  done
  if [ "$outcome" != ended ]; then kill "$tool" 2> /dev/null || true; fi
  rc=0; wait "$tool" 2> /dev/null || rc=$?
  if [ "$outcome" = ended ]; then
    if [ -s "$H/$1.memgraph" ]; then outcome=saved
    elif grep -q 'appropriate privileges' "$H/$1.txt"; then outcome=refused
    else outcome=failed; fi
  fi
  by=none; if [ "$outcome" = dialog ]; then by=$(asked); fi
  echo "graph_$1=$outcome|$rc|$i|$by"
}
objects() { /usr/bin/heap --noContent --addresses='.*(SurfaceView|Surface|TerminalController|TerminalWindow)' "$H/$1.memgraph" 2> /dev/null | sed -n 's/^ *\\(0x[0-9a-f]*\\): \\(.*\\) (.*/\\1 \\2/p'; }
surfaces() { objects "$1" | awk '$2 ~ /(^|\\.)SurfaceView$/ { print $1 }'; }`;

/** Whether the guest lets the tool read a process: first the run's own `sleep`, then the app. */
export const allowedScript = (): string => `set -e
${GRAPH}
echo "developer_mode=$(/usr/sbin/DevToolsSecurity -status 2>&1 | grep -oE 'enabled|disabled' | head -1 || true)"
/bin/sleep 600 > /dev/null 2>&1 &
own=$!
graph sleep "$own"; kill "$own"
if [ "$outcome" = saved ]; then
  app=$(cat "${SV_DIR}/app-pid.txt")
  if [ "$(ps -o comm= -p "$app")" = "${APP_EXECUTABLE}" ]; then graph app "$app"; else echo "graph_app=no-app|0|0|none"; fi
  if [ "$outcome" = saved ]; then echo "app_surfaces=$(surfaces app | wc -l | tr -d ' ')"; fi
else echo "graph_app=not-tried|0|0|none"; fi
echo "marker=au-holders-allowed"
`;

/** The cycles of the shell family with graphs: one at each settled count, a second while a pane is kept, and one after the next pane. */
export const holdersScript = (): string => `set -e
${CYCLE}
${GRAPH}
shot() {
  look "from_$1"; graph "$1" "$app"; look "to_$1"
  if [ "$outcome" != saved ]; then echo "halted=$outcome at $1"; echo "marker=au-holders"; exit 0; fi
}
count() {
  settle "$1"; shot "$1-1"
  if [ -s "${AU_DIR}/out/kept.txt" ]; then sleep ${AGAIN_SECONDS}; shot "$1-2"; fi
}
count before
cycles 1 ${CYCLES / 2}
count middle
cycles ${CYCLES / 2 + 1} ${CYCLES}
if open_one; then echo "cycle_open=$(fate)"; end_one open; else echo "cycle_open=none|none|none"; fi
count after
if open_one; then echo "cycle_next=$(fate)"; end_one next; else echo "cycle_next=none|none|none"; fi
count next
echo "halted=no"
echo "marker=au-holders"
`;

/** Print the owners of each surface of each graph into one file, and pack the graphs. */
export const readScript = (): string => `set -e
${GRAPH}
: > "${RUN_DIR}/${TRACES}"
for f in "$H"/*-[12].memgraph; do
  g=$(basename "$f" .memgraph); echo "== graph $g"; objects "$g" | sed 's/^/object /'
  for a in $(surfaces "$g"); do
    echo "== trace $g $a"; rc=0
    perl -e 'alarm shift; exec @ARGV' ${TRACE_SECONDS} /usr/bin/leaks --quiet --noContent --traceTree="$a" "$f" > "$H/trace.txt" 2>&1 || rc=$?
    head -c ${TRACE_BYTES} "$H/trace.txt"; echo; echo "== end $rc $(wc -c < "$H/trace.txt" | tr -d ' ')"
  done
done >> "${RUN_DIR}/${TRACES}"
tar -czf "${RUN_DIR}/${GRAPHS}" -C "$H" $(cd "$H" && ls *.memgraph)
echo "traces_sha256=$(shasum -a 256 "${RUN_DIR}/${TRACES}" | cut -d' ' -f1)"
echo "graphs_sha256=$(shasum -a 256 "${RUN_DIR}/${GRAPHS}" | cut -d' ' -f1)"
echo "marker=au-holders-read"
`;

const before = (name: string): GuestStep[] => {
	const at = STEPS.shell.findIndex((s) => s.name === name);
	if (at < 0) throw new Error(`no step ${name}`);
	return STEPS.shell.slice(0, at);
};

export const HOLDER_STEPS: GuestStep[] = [
	...before("au-cycles"),
	guestStepOf("au-holders-allowed", allowedScript(), 600),
	guestStepOf("au-holders", holdersScript(), 3600),
	endStep(2, "quit"),
	guestStepOf("au-holders-read", readScript(), 3600),
	...closing(),
];

export const holdersDigest = (): string =>
	sha256(canonicalLine({ family: "holders", steps: HOLDER_STEPS }));

/** Why a run ends here, or null: the guest did not let the tool read a process, or something asked the user. */
export function holderStop(
	name: string,
	kv: ReadonlyMap<string, string>,
): string | null {
	if (name === "au-holders") {
		const at = kv.get("halted") ?? "no word";
		return at === "no" ? null : at;
	}
	if (name !== "au-holders-allowed") return null;
	for (const of of ["sleep", "app"]) {
		const [outcome = "", , , by] = (kv.get(`graph_${of}`) ?? "none").split("|");
		if (outcome !== "saved")
			return `${outcome} at ${of}${outcome === "dialog" ? ` by ${by}` : ""}`;
	}
	return Number(kv.get("app_surfaces")) > 0
		? null
		: "the app's graph names no surface";
}
