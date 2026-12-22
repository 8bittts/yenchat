// The guest side and the judge of the upgrade run (`_docs/16-rebuild.md` →
// Upgrade runs in the guest): 1.313 from its release image on a populated
// home, a handled quit, the signed candidate put in place over
// /Applications/YEN.app with `ditto`, and a launch by path. 2.000 promises a
// 1.313 user that the update installs and the app runs, so the judge asks for
// exactly that. Each script runs inside the guest through
// `limactl shell ... /bin/sh -s` and prints `key=value` step markers.

import { canonicalLine } from "../../lib/rebuild-data";
import { RUN_DIR } from "./guest-run";
import { SV_DIR } from "./guest-survival";
import type { Pins } from "./guest-survival-check";

const UP_DIR = `${RUN_DIR}/up`;
const APP_EXECUTABLE = "/Applications/YEN.app/Contents/MacOS/yen";
const PANE_TERM = "xterm-yen";
export const UPGRADE_KIND = "upgrade-install";

/** How the run moves between the builds. */
export const TRANSITION_METHOD = {
	end: "handled quit: NSRunningApplication.terminate on the recorded pid",
	replace: "ditto of the staged signed bundle over /Applications/YEN.app",
	launch: "open -a /Applications/YEN.app (launch by path)",
} as const;

const LABEL = /^[a-z0-9-]{1,40}$/;

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/**
 * Prepare the home: every pane shell appends `<pid> <TERM>` to `prompts.txt`
 * once, at its first prompt after the rc files.
 */
export function upHomeScript(): string {
	return `set -e
mkdir -p "${UP_DIR}" "${SV_DIR}"
cat >> "$HOME/.zshenv" <<'YEN_UP'
_yen_up_first() {
  precmd_functions=(\${precmd_functions:#_yen_up_first})
  print -r -- "$$ \${TERM:-none}" >> "${UP_DIR}/prompts.txt"
}
typeset -ga precmd_functions
precmd_functions+=(_yen_up_first)
YEN_UP
echo "marker=up-home"
`;
}

/** Read the installed app's effective config (`+show-config`) from the 1.313 home. */
export function showConfigScript(): string {
	const F = `${UP_DIR}/show-config.txt`;
	return `set -e
rc=0
YEN_CLI_SUPPORT_ACTIONS=1 perl -e 'alarm 30; exec @ARGV or exit 127' /Applications/YEN.app/Contents/MacOS/yen +show-config --no-pager > "${F}" 2> "${F}.err" < /dev/null || rc=$?
echo "show_config_exit=$rc"
echo "show_config_lines=$(wc -l < "${F}" | tr -d ' ')"
echo "marker=up-show-config"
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

/** Count the crash records YEN and macOS keep for the app. */
export function crashCountScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
n=$( { find "$HOME/.local/state/yen/crash" -type f 2> /dev/null; find "$HOME/Library/Logs/DiagnosticReports" -type f -iname 'yen*' 2> /dev/null; } | wc -l | tr -d ' ')
echo "crash_records=$n"
echo "marker=up-crash-${label}"
`;
}

export interface LaunchFacts {
	app_before: string;
	app_count: string;
	app_executable: string;
	open_exit: string;
	prompts_before: number;
	prompts_after: number;
	term: string;
	ended_by: string;
}

export interface UpgradeRecord {
	kind: typeof UPGRADE_KIND;
	home: "current";
	transition: Record<string, string>;
	pins: Pins;
	launches: { release: LaunchFacts; candidate: LaunchFacts };
	installed: { codesign: string; exe_sha256: string };
	show_config_exit: string;
	crash_records: { before: number; after: number };
}

/** A marker a step must print. */
export function markerOf(kv: Map<string, string>, key: string): string {
	const value = kv.get(key);
	if (value === undefined) throw new Error(`the run printed no ${key} marker`);
	return value;
}

/** One launch's facts from its launch, prompt and quit steps. */
export function launchFacts(
	launch: Map<string, string>,
	prompt: Map<string, string>,
	quit: Map<string, string>,
	promptsBefore: number,
): LaunchFacts {
	return {
		app_before: markerOf(launch, "app_before"),
		app_count: markerOf(launch, "app_count"),
		app_executable: markerOf(launch, "app_executable"),
		open_exit: markerOf(launch, "open_exit"),
		prompts_before: promptsBefore,
		prompts_after: Number(markerOf(prompt, "prompt_lines")),
		term: markerOf(prompt, "last_term"),
		ended_by: markerOf(quit, "ended_by"),
	};
}

function launchFindings(build: string, l: LaunchFacts): string[] {
	const out: string[] = [];
	if (l.app_before !== "no") out.push("a YEN process ran before the launch");
	if (l.open_exit !== "0") out.push(`open exited ${l.open_exit}`);
	if (l.app_count !== "1") out.push(`${l.app_count} YEN processes ran`);
	if (l.app_executable !== APP_EXECUTABLE)
		out.push(`${l.app_executable} ran, not the installed app`);
	if (!(l.prompts_after > l.prompts_before))
		out.push("no new pane reached its prompt");
	if (l.term !== PANE_TERM) out.push(`the pane's TERM is ${l.term}`);
	if (l.ended_by !== "quit") out.push(`ended by ${l.ended_by}`);
	return out.map((f) => `${build}: ${f}`);
}

/** Why the record does not show the pinned candidate install over 1.313 and run. */
export function upgradeFindings(r: UpgradeRecord | null, pins: Pins): string[] {
	if (!r) return ["no upgrade record: run 103-guest-upgrade.ts --run"];
	const out: string[] = [];
	const same = (a: object, b: object) => canonicalLine(a) === canonicalLine(b);
	if (!same(r.pins.candidate, pins.candidate))
		out.push("the record is of another candidate; run again");
	if (!same(r.pins.release, pins.release))
		out.push("the record is of another release; run again");
	out.push(...launchFindings("release", r.launches.release));
	if (r.installed.exe_sha256 !== r.pins.candidate.executable_sha256)
		out.push("the installed app is not the candidate");
	if (r.installed.codesign !== "verified")
		out.push(`the installed candidate's signature is ${r.installed.codesign}`);
	out.push(...launchFindings("candidate", r.launches.candidate));
	if (r.show_config_exit !== "0")
		out.push(
			`the candidate's +show-config exited ${r.show_config_exit} on the 1.313 config`,
		);
	const added = r.crash_records.after - r.crash_records.before;
	if (added !== 0)
		out.push(`${added} crash record${added === 1 ? " was" : "s were"} added`);
	return out;
}
