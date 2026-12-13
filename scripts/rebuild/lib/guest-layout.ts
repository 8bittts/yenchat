// Which tab a restored window selects (`_docs/16-rebuild.md` → Shells,
// AppleScript and cycles in the guest): the steps of the `au-layout` runs, as
// data.
//
// A run opens two windows of two tabs each with AppleScript's new window and
// new tab, with no undo, so each window's second tab is the selected one. It
// reads the windows, quits through the app's own quit command, relaunches the
// app and reads them again from a pane the relaunched app opens. The script
// family's own files are reused, and its judged list and digest stay as they
// are. These runs are no part of the judged set.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import {
	AU_DIR,
	closing,
	type GuestStep,
	guestStepOf,
	openScript,
	PLACES,
	resultScript,
	STEPS,
} from "./guest-auto";
import { appRuns, scriptHead, stateJob } from "./guest-auto-jobs";
import { launchSessionsScript, SE_DIR } from "./guest-sessions";
import type { AppKind } from "./guest-survival";

export const LAYOUT_RUNS: Record<string, AppKind> = {
	"au-layout-release": "release",
	"au-layout-candidate": "candidate",
};

/** The panes: the launching pane's window gets a tab, and a new window gets one too. */
export const LAYOUT_PANES = ["layout", "l-ta", "l-w1", "l-t1"] as const;
const FOLDERS = [...LAYOUT_PANES, "lprobe"];

export const layoutJob =
	(): string => `${scriptHead(PLACES, "layout")}${appRuns(PLACES)}
me=$YEN_SURFACE_ID
id_ta=$(ask open tab "$S/work/l-ta" "$me"); need l-ta "$id_ta"; need l-ta "$(wait_shell l-ta)"
id_w1=$(ask open window "$S/work/l-w1" "$me"); need l-w1 "$id_w1"; need l-w1 "$(wait_shell l-w1)"
id_t1=$(ask open tab "$S/work/l-t1" "$id_w1"); need l-t1 "$id_t1"; need l-t1 "$(wait_shell l-t1)"
put id_layout "$me"; put id_l-ta "$id_ta"; put id_l-w1 "$id_w1"; put id_l-t1 "$id_t1"
sleep 3
state saved
ask quit || true
i=0; while app_runs && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
put app_after_quit "$(app_runs && echo alive || echo gone)"
finish
`;

const JOBS: Record<string, string> = {
	layout: layoutJob(),
	lprobe: stateJob(PLACES, "lprobe"),
};

/** Write the two jobs and their folders next to the script family's files. */
export const layoutToolsScript = (): string => `set -e
${FOLDERS.map((l) => `mkdir -p "${SE_DIR}/work/${l}/sub"`).join("\n")}
${Object.entries(JOBS)
	.map(
		([l, t]) =>
			`cat > "${AU_DIR}/job/${l}.sh" <<'YEN_AU_FILE'\n${t.replace(/\n$/, "")}\nYEN_AU_FILE\n/bin/sh -n "${AU_DIR}/job/${l}.sh"`,
	)
	.join("\n")}
echo "jobs=${Object.keys(JOBS).length}"
echo "marker=au-layout-tools"
`;

const tracked = (name: string): GuestStep => {
	const step = STEPS.script.find((s) => s.name === name);
	if (!step) throw new Error(`no step ${name} in the script list`);
	return step;
};

export const LAYOUT_STEPS: GuestStep[] = [
	...["sessions", "se-tools", "au-tools", "au-config-1"].map(tracked),
	guestStepOf("au-layout-tools", layoutToolsScript()),
	guestStepOf("se-launch-1", launchSessionsScript(1, "layout")),
	// Its last act is the app's own quit command.
	{
		...guestStepOf("au-result-layout", resultScript("layout", 120), 240),
		ends: "script",
	},
	tracked("se-launch-2"),
	tracked("au-pause-restored"),
	guestStepOf("au-open-lprobe", openScript("lprobe", ["lprobe"])),
	guestStepOf("au-result-lprobe", resultScript("lprobe", 120), 240),
	tracked("au-end-2"),
	...closing(),
];

export const layoutDigest = (): string =>
	sha256(canonicalLine({ family: "layout", steps: LAYOUT_STEPS }));
