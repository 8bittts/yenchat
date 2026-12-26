// What each pending acceptance row waits for, and the tests that prove a row
// (`_docs/16-rebuild.md` → What a row waits for).
//
// A wait has one of three forms:
//   run <script> [arguments]   a run that a person starts on the signed build;
//                              `130 --group <N>` drives the verify copy on screen
//   suite <name>               a native suite of the lanes in `native-lanes.ts`
//   person: <place>: <what>    a person does it there and sees the row's expected
//                              result; the place is a step of the sitting or a
//                              check on this Mac, both in `_docs/16-rebuild.md`
//
// `RULINGS` holds the rows that no guest generator judges: this table gives
// their status. A row passes when each named test title is in its file and no
// wait is left; `bun run test` runs those tests. A suite wait ends when the
// committed lane record is of the candidate's sources and lists the suite as
// passed, a lane's own wait when the lane did (`laneEnds`), and the wait for a release gate when its record stands
// (`release-gates.ts`), and so for a check on a screen (`window-checks.ts`)
// and for a guest run of `guest-rows.ts`. `runWaits` names the run of each row
// that another guest generator judges, from that generator's own table.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row } from "../../lib/rebuild-data";
import {
	PANE_EPV_JUDGES,
	PANE_JUDGES,
	signedCommit,
} from "../104-guest-pane-contracts";
import {
	readWatchRecords,
	WATCH_JUDGES,
	watchInputs,
} from "../105-guest-telemetry-watch";
import { SD_JUDGES } from "../106-guest-session-dir";
import { readBuild } from "./candidate-builds";
import { setPath, setRows } from "./exit-data";
import { AUTO_ROWS, checkAuto } from "./guest-auto-check";
import { CONFIG_JUDGES } from "./guest-config-check";
import { PATH_RUN, pathInputs } from "./guest-config-path";
import { readRowFacts, readRowRecords, rowEnds, rowWait } from "./guest-rows";
import { ECA_JUDGES } from "./guest-sessions-eca";
import { EPV_JUDGES } from "./guest-sessions-epv";
import {
	ESS_JUDGES,
	type EssBy,
	type EssJudge,
	essJudgment,
	judgedInputs,
	type ScfRow,
} from "./guest-sessions-ess";
import { GT_JUDGES } from "./guest-tests";
import { HAND_RUNS, ranEnds, readHandRecord, seenEnds } from "./hand-record";
import { RECORD_ROWS } from "./matrix-records";
import { type CapturedTest, LANES, treeInvocations } from "./native-lanes";
import {
	GROUPS,
	groupsOf,
	groupWait,
	personEnds,
	readPersonRecord,
} from "./person-checks";
import {
	type Ends,
	gateEnds,
	RELEASE_GATE,
	readGateFacts,
	readGatesRecord,
	SIGNING_CHECK,
} from "./release-gates";
import { RUNTIME_CAPTURE_JUDGES } from "./runtime-capture-judges";
import {
	COPY_SCRIPT,
	LAUNCH_SCRIPT,
	LAYOUT_SCRIPT,
	MEMORY_SCRIPT,
	readWindowFacts,
	readWindowRecord,
	windowEnds,
} from "./window-checks";

export const WAIT_SETS = [
	"entry-identity",
	"entry-privacy",
	"entry-sessions",
	"entry-shell-cli",
	"entry-workspace",
	"inventory-acceptance",
];
/** The suites that a lane run on the operator's screen passed (`124-row-waits.ts --native`). */
export const NATIVE_RECORD = "rebuild/native-lanes.json";

export interface NativeRecord {
	/** The commit whose build ran. */
	commit: string;
	/** The digest of the sources that build read (`host-inputs.ts`). */
	host_inputs: string;
	lanes: Record<string, LaneOutcome>;
	/** Each suite whose every test passed, with its test count. */
	suites: Record<string, number>;
}

export interface LaneOutcome {
	passed: number;
	/** Each test with another result, by suite and name. */
	others: Record<string, { result: string; reason: string | null }>;
}

type LaneTest = Pick<CapturedTest, "suite" | "test" | "result" | "reason">;

export interface Ruling {
	/** `tests/<file>` → the titles of the tests that prove the row, or a part of it. */
	tests?: Record<string, string[]>;
	waits?: string[];
	/** Text of the row that this table owns. */
	text?: Partial<Record<"contract" | "fixture" | "expected" | "check", string>>;
}

const suites = (...names: string[]): Ruling => ({
	waits: names.map((n) => `suite ${n}`),
});
const and = (r: Ruling, ...waits: string[]): Ruling => ({
	...r,
	waits: [...(r.waits ?? []), ...waits],
});
/** A step of the sitting at the guest's screen, and what a person does or sees there. */
const sitting = (step: number, what: string) =>
	`person: step ${step} of the sitting: ${what}`;
/** A check with real hardware on this Mac, and what a person does or sees there. */
const byHand = (check: number, what: string) =>
	`person: check ${check} on this Mac: ${what}`;
const person = (step: number, what: string): Ruling => ({
	waits: [sitting(step, what)],
});
const runs = (...commands: string[]): Ruling => ({
	waits: commands.map((c) => `run ${c}`),
});

const RUN_OF: [RegExp, string][] = [
	[/^cp-/, "scripts/rebuild/131-guest-config-path.ts"],
	[/^au-/, "scripts/rebuild/13-guest-automation.ts"],
	[/^gt-/, "scripts/rebuild/119-guest-tests.ts"],
	[/^pc-/, "scripts/rebuild/104-guest-pane-contracts.ts"],
	[/^tw-/, "scripts/rebuild/105-guest-telemetry-watch.ts"],
	[/^sd-/, "scripts/rebuild/106-guest-session-dir.ts"],
	[/^se-/, "scripts/rebuild/99-guest-sessions.ts"],
];

function runWait(run: string): string {
	const script = RUN_OF.find(([pattern]) => pattern.test(run))?.[1];
	if (!script) throw new Error(`no script runs ${run}`);
	return `run ${script} --run ${run}`;
}

/** The guest runs that observe a part of a row whose other part a person check reads. */
const HALVES: Record<string, EssBy[]> = {
	"EPV-discovery-on-request": [
		{ run: "tw-candidate", facts: ["watch-hour", "no-discovery"] },
		{ run: "tw-control", facts: [] },
	],
	"EWS-config-path": [
		{
			run: PATH_RUN,
			facts: ["reads-yen-config", "ignores-ghostty", "files-unchanged"],
		},
	],
	"ESS-long-socket-path-stays-ephemeral": [
		{ run: "se-ops-candidate", facts: ["long-path-ephemeral"] },
		{ run: "se-ops-control", facts: [] },
	],
	"IAC-undo-timeout-default": [
		{ run: "au-script-candidate", facts: ["undo.pane", "undo.late"] },
	],
};

const halfWaits = (id: string): string[] =>
	(HALVES[id] ?? []).map((by) => runWait(by.run));

/** A row that `130-person-checks.ts` reads off the screen, with what a guest run observed of it. */
const drive = (id: string): Ruling => ({
	waits: [...halfWaits(id), ...groupsOf(id).map(groupWait)],
});

/** A row whose native tests are built with the backend of the terminal, so a run also looks at it from outside. */
const outside = (id: string, by: Ruling): Ruling =>
	and(by, ...(drive(id).waits ?? []));

const T165 = "tests/165-cli-sessions.test.ts";
const T172 = "tests/172-cli-sessions-remote.test.ts";
const T177 = "tests/177-cli-sessions-remote-listing-attach.test.ts";
const T182 = "tests/182-cli-sessions-status-dropping-transport.test.ts";
const T184 = "tests/184-cli-sessions-tailscale-check.test.ts";
const T568 = "tests/568-session-listing-clauses.test.ts";
const REAL_ATTACH =
	"attach ends as zmx does: with 0 once the shell inside ends, whatever its status";
const REAL_ZMX = "lists pane sessions, ends one, and refuses unusable ids";
const ONE_SESSION =
	"attach runs the session's own build, and kill removes its records";

/** The CLI half of one remote exit code is proved here; the app's reading of it is RemoteSessionsTests. */
const remoteExit = (file: string, title: string): Ruling => ({
	tests: { [file]: [title] },
	waits: ["suite RemoteSessionsTests"],
});

const SESSIONS: Record<string, Ruling> = {
	"ESS-attach-exit-status": {
		tests: {
			[T165]: [REAL_ATTACH, "attach ends with the status of a zmx that fails"],
		},
		text: {
			fixture:
				"A session of the vendored zmx whose shell runs `exit 3`, and one whose recorded zmx fails with 7",
			expected:
				"`yen sessions attach` in a terminal ends with 0 for the first, as `zmx attach` does, and with 7 for the second.",
		},
	},
	"ESS-cli-attach-local": {
		tests: { [T165]: [REAL_ZMX, REAL_ATTACH], [T568]: [ONE_SESSION] },
	},
	"ESS-cli-kill-local": {
		tests: {
			[T165]: [REAL_ZMX],
			[T172]: ["kill takes no --host"],
			[T568]: [ONE_SESSION],
		},
	},
	"ESS-cli-list": {
		tests: {
			[T568]: [
				"gives the state, a dash for no start time and ? for a control character",
				"--help and -h print the usage and exit 0",
				"a build that fails leaves the other sessions listed, and says so",
			],
		},
	},
	"ESS-cli-porcelain": {
		tests: {
			[T165]: ["prints a versioned tab-separated listing with --porcelain"],
			[T177]: ["replaces C1 control characters in a directory"],
			[T568]: [
				"gives the state, a dash for no start time and ? for a control character",
				"a build record YEN did not write is unreachable, and its program never runs",
			],
		},
	},
	"ESS-hosts-action-rows-type-only": person(
		4,
		"choose each state row and see its command at the prompt, not run; the app uses the clipboard for it, so no group of person checks does this on a Mac in use",
	),
	"ESS-hosts-intent-only": suites(
		"RemoteHostsPaletteRowsTests",
		"RemoteHostsStoreTests",
	),
	"ESS-hosts-palette-rows": suites("RemoteHostsPaletteRowsTests"),
	"ESS-hosts-refresh-cadence": suites(
		"RemoteHostsStoreContractTests",
		"RemoteHostsStoreTests",
	),
	"ESS-hosts-sidebar-section": drive("ESS-hosts-sidebar-section"),
	"ESS-inherited-zmx-session-dropped": {
		tests: {
			"tests/179-cli-sessions-inherited-zmx-session.test.ts": [
				"does not stop the reaper's listing or the CLI from listing and ending a session",
			],
		},
		waits: ["suite PersistentSessionsTests"],
	},
	"ESS-long-socket-path-stays-ephemeral": {
		...drive("ESS-long-socket-path-stays-ephemeral"),
		text: {
			fixture:
				"The candidate as com.yenchat.yen in a disposable user, with HOME so long that the socket path passes 103 bytes; its verify copy with a home folder of such a length, beside a control with a short one",
		},
	},
	"ESS-password-detection-in-session": {
		...drive("ESS-password-detection-in-session"),
		text: {
			check: "signed-app",
			fixture:
				"Verify copy; run `read -rs` in an ephemeral pane, and in a persistent pane with Keep Sessions Running on",
			expected:
				"Both panes show the engine's password-input indicator while `read -s` waits, and the engine turns on secure input for the copy; removing <UUID>.tty makes the persistent pane stop showing it and leaves secure input off (negative control).",
		},
	},
	"ESS-quit-skips-remote-pane": drive("ESS-quit-skips-remote-pane"),
	"ESS-reconnecting-mark-tab": drive("ESS-reconnecting-mark-tab"),
	"ESS-remote-close-no-confirmation": outside(
		"ESS-remote-close-no-confirmation",
		suites("RemoteCloseConfirmationTests"),
	),
	"ESS-remote-exit-0": remoteExit(
		T182,
		"a complete listing is 0 and its stderr is not shown",
	),
	"ESS-remote-exit-1": remoteExit(
		T172,
		"passes well-formed rows through and drops the rest",
	),
	"ESS-remote-exit-10": remoteExit(T172, "ssh failing with %j exits %d"),
	"ESS-remote-exit-11": remoteExit(T172, "ssh failing with %j exits %d"),
	"ESS-remote-exit-12": remoteExit(T172, "a peer without YEN exits 12"),
	"ESS-remote-exit-13": remoteExit(
		T172,
		"a peer whose YEN predates yen sessions exits 13",
	),
	"ESS-remote-exit-14": remoteExit(
		T172,
		"attaching to a session the peer does not have exits 14",
	),
	"ESS-remote-exit-15": remoteExit(T172, "ssh failing with %j exits %d"),
	"ESS-remote-exit-16": remoteExit(T172, "ssh failing with %j exits %d"),
	"ESS-remote-exit-17": remoteExit(
		T184,
		"stops at once with 17 and the step, without the link",
	),
	"ESS-remote-exit-2": remoteExit(
		"tests/176-cli-sessions-remote-contract.test.ts",
		"refuses %j before running ssh",
	),
	"ESS-remote-pane-labels": suites(
		"RemotePanesContractTests",
		"RemotePanesTests",
	),
	"ESS-remote-pane-open-or-focus": drive("ESS-remote-pane-open-or-focus"),
	"ESS-remote-pane-restore": {
		...and(
			suites("RemotePanesTests"),
			...(drive("ESS-remote-pane-restore").waits ?? []),
		),
		tests: {
			"yen-terminal/overlays/macos/Tests/Sessions/RemotePanesTests.swift": [
				"savedIdentitiesDropOnlyTheEntriesThatFailValidation",
			],
		},
		text: {
			fixture:
				"Saved state with a remote pane, and the loopback peer started 20 s after launch; the native suite for an entry with an invalid target",
		},
	},
	"ESS-remote-pane-split-is-local": drive("ESS-remote-pane-split-is-local"),
	"ESS-remote-pane-wrapper-exit": suites(
		"RemotePanesContractTests",
		"RemotePanesTests",
	),
	"ESS-tab-session-state": suites("SessionStateTests"),
	"ESS-tailscale-peer-filter": suites(
		"TailscaleDiscoveryTests",
		"TailscaleEmbeddedNodeTests",
	),
	"ESS-tailscale-states": suites(
		"RemoteHostsPaletteRowsTests",
		"TailscaleDiscoveryTests",
	),
	"ESS-tailscale-target-resolution": suites("TailscaleNameResolutionTests"),
	"ESS-two-mac-end-to-end": drive("ESS-two-mac-end-to-end"),
	"ESS-unusable-record-unreachable": {
		tests: {
			[T568]: [
				"a build record YEN did not write is unreachable, and its program never runs",
			],
		},
		waits: ["suite PersistentSessionReaperTests"],
	},
	"ESS-zmx-daemon-clean-exit": {
		tests: {
			"tests/181-zmx-daemon-shutdown.test.ts": [
				"every ended session daemon exits 0 and a running session survives",
			],
		},
		text: {
			fixture:
				"The vendored zmx, whose digest yen-terminal/.zmx-baseline pins; 3 sessions, 2 rounds, and one session that keeps counting",
			expected:
				"Each ended daemon exits 0, none aborts, and the counting session survives.",
		},
	},
};

const PRIVACY: Record<string, Ruling> = {
	"EPV-crash-free": {
		...runs("scripts/manual/12-check-recent-crashes.sh"),
		text: {
			fixture:
				"scripts/manual/12-check-recent-crashes.sh after the walk of the signed build, with that build at /Applications/YEN.app, because the script counts no crash of another copy",
		},
	},
	"EPV-crash-records-private": {
		...drive("EPV-crash-records-private"),
		tests: {
			"tests/605-private-state-folders.test.ts": [
				"keep other accounts away from the crash records",
				"are repaired at every launch",
			],
		},
		text: { check: "signed-app" },
	},
	"EPV-cursor-key-keychain": {
		...and(
			suites("TokenPlanUsageTests"),
			rowWait("rr-keychain"),
			rowWait("rr-keychain-control"),
			sitting(
				6,
				"with another program's item under YEN's name in the Keychain, press Disconnect in YEN and see that it stays connected and says that the Keychain refused",
			),
		),
		text: {
			fixture:
				"The app's own key store, compiled for a guest clone, with a made-up key and a stand-in for Cursor's server; then Disconnect in the shipped app",
			expected:
				"One generic password with service `<bundle id>.token-usage` and account `cursor-plan` exists; Disconnect and Reset delete the item, and a refused delete is told; an out-of-range percentage is clamped; each request that the app's code builds goes to https://api2.cursor.sh with no cookies. The address limit: the source sends the key from one function with that one fixed host and refuses redirects, and the shipped program holds that host's address; no check watched the shipped app's own connection.",
		},
	},
	"EPV-dictation-local": person(
		5,
		"dictate twice while a shell counts YEN's connections, and see none",
	),
	"EPV-discovery-on-request": drive("EPV-discovery-on-request"),
	"EPV-dmg-layout": {
		waits: [
			`run ${LAYOUT_SCRIPT}`,
			rowWait("rr-display"),
			sitting(
				2,
				"open the image twice on the guest's Retina display, and look at the 2 pictures that rr-display keeps of a 1x display: see the same layout, crisp art and both labels readable",
			),
		],
		text: {
			expected:
				"The script passes with its Finder checks, and the window shows the app and the Applications link in place on both kinds of display.",
		},
	},
	"EPV-download-route": {
		...runs("tests/10-production.prod.ts"),
		text: {
			fixture:
				"After 2.000 is published: production web /download route fetched with redirects off",
		},
	},
	"EPV-link-to-code-refused": {
		...suites("UntrustedURLTests"),
		tests: {
			"tests/607-untrusted-link-indirection.test.ts": [
				"a link never opens a file that leads to code",
			],
		},
	},
	"EPV-macos-floor": {
		...runs(RELEASE_GATE),
		text: {
			expected:
				"LSMinimumSystemVersion is 27.0, and `lipo -archs` reports only arm64 for every Mach-O file but Sparkle's 5 universal files, which _docs/04-security.md exempts.",
		},
	},
	"EPV-memory-leaks": {
		...drive("EPV-memory-leaks"),
		text: {
			fixture:
				"Open and close cycles of a split, Settings, the palette and the sidebar. A Debug build with the candidate's host inputs, because `leaks` reads no signed release app: 50 cycles, `leaks` on the PID. The verify copy with the shipped code: 6 rounds of 8 cycles, and `footprint` after each",
			expected:
				"`leaks` names no class of the YEN overlay, and the leaked bytes after cycle 50 are not above those after cycle 10. The footprint of the shipped code levels off: from round 4 to round 6 it rises by less than one memory page a cycle.",
		},
	},
	"EPV-no-listener": drive("EPV-no-listener"),
	"EPV-preferences-domain": {
		...drive("EPV-preferences-domain"),
		text: {
			check: "signed-app",
			fixture:
				"The preferences that the verify copy leaves at the end of each group of person checks, each begun with an empty domain",
			expected:
				"Every key matches one of the two prefixes, is a system-owned key, or is `SecureInput`, which keeps Ghostty's name; no other key is under a Ghostty name.",
		},
	},
	"EPV-signing-notarization": {
		...runs(RELEASE_GATE, SIGNING_CHECK, "scripts/06-verify-download-links.sh"),
		text: {
			fixture:
				"The app and the finished release files; scripts/06-verify-download-links.sh after the publish step puts version.json of 2.000 in public/stable",
			expected:
				"`spctl -a -vv` accepts the app; `stapler validate` passes on the image; Sparkle's EdDSA signature verifies; version.json names the release tag.",
		},
	},
	"EPV-third-party-notices": {
		tests: {
			"tests/171-third-party-notices.test.ts": [
				"every vendored component has a notice that grants a license and names a copyright holder",
				"the bundle check requires every tracked notice in the app, byte for byte",
				"both release gates run the notice checks",
			],
		},
		...runs(RELEASE_GATE),
	},
	"EPV-untrusted-config": and(
		suites("AgentWorkingDirectoryTests", "RemotePanesTests"),
		...(drive("EPV-untrusted-config").waits ?? []),
	),
};

const SHELL: Record<string, Ruling> = {
	"ECA-browse-edit-key": {
		tests: {
			"tests/342-yazi-edit-handoff.test.ts": [
				"opens the file in $EDITOR with its quoted arguments",
				"passes several files after a single end-of-options marker",
				"fails with the wrapper's message and starts no editor when the helper is missing",
			],
		},
		text: {
			check: "automated",
			fixture:
				"The editor wrapper of this checkout in the bundle's folder shape; EDITOR set to a stand-in that records argv; one file, two files, and a copy without lib/editor-handoff.sh",
			expected:
				"One file opens in $EDITOR with its quoted arguments; several files go after one end-of-options marker; without the helper the wrapper exits 1 with `shared editor handoff helper is unavailable.` and starts no editor.",
		},
	},
	"ECA-shell-start-no-process": {
		tests: {
			"tests/341-shell-integration-retired-hooks.test.ts": [
				"starts no yen at startup or on cd, leaves no other variable and no exit hook",
				"forks no process at startup, at a prompt or on cd",
				"starts no yen at startup or on cd, leaves no other variable and keeps the user's EXIT trap",
				"YEN's part forks no process at startup, at a prompt or on cd in bash",
			],
		},
		text: {
			check: "automated",
			fixture:
				"An interactive zsh and bash with this checkout's integration files, a stand-in yen that records each start, a sandbox that denies a fork, and a user EXIT trap in bash",
			contract:
				"YEN's shell integration starts no process at startup or on `cd` and leaves the user's EXIT trap alone",
			expected:
				"In zsh and bash, startup, a prompt and a `cd` start no `yen`, and YEN's part starts no other process; zsh starts none at all, and the engine's own bash file runs `dirname` once at startup under macOS's bash. zsh gets no exit hook and bash keeps the user's own EXIT trap as the only one.",
		},
	},
};

const WORKSPACE: Record<string, Ruling> = {
	"EWS-appearance-cursor": and(
		suites("SettingsConfigMergeTests", "SettingsAppearanceControlsTests"),
		...(drive("EWS-appearance-cursor").waits ?? []),
	),
	"EWS-appearance-font": and(
		suites("SettingsConfigMergeTests", "SettingsAppearanceControlsTests"),
		...(drive("EWS-appearance-font").waits ?? []),
	),
	"EWS-appearance-opacity": {
		...drive("EWS-appearance-opacity"),
		text: {
			contract: "background-opacity applies while YEN runs",
			expected:
				"config.yen holds `background-opacity = 0.80`; an open window shows 0.8 at once and after a relaunch.",
		},
	},
	"EWS-appearance-padding": suites(
		"SettingsConfigMergeTests",
		"SettingsAppearanceControlsTests",
	),
	"EWS-appearance-scroll-bar": suites("SettingsConfigMergeTests"),
	"EWS-background-image": person(
		9,
		"choose and remove a background image, and see Image Fills and the line in config.yen come and go",
	),
	"EWS-background-image-retry": suites("TerminalBackgroundImageLoaderTests"),
	"EWS-background-image-scope": drive("EWS-background-image-scope"),
	"EWS-bell-dock": person(
		9,
		"ring the bell behind Finder and in YEN, and see the Dock icon bounce once, with no badge",
	),
	"EWS-border-controls": suites("WindowBorderPreferencesTests"),
	"EWS-border-effects": suites(
		"WindowBorderPreferencesTests",
		"WindowBorderRenderingPolicyTests",
	),
	"EWS-border-rendering": drive("EWS-border-rendering"),
	"EWS-border-spark-timing": suites("WindowBorderRenderingPolicyTests"),
	"EWS-chrome-appearance": outside(
		"EWS-chrome-appearance",
		suites("TerminalChromeAppearanceTests"),
	),
	"EWS-closed-pane-released": outside(
		"EWS-closed-pane-released",
		suites(
			"ClosedPaneReleaseTests",
			"DeveloperPaneLifetimeTests",
			"DeveloperPaneRouteTests",
		),
	),
	"EWS-cmd-v-paste": and(
		suites(
			"TerminalClipboardImagePasteboardTests",
			"TerminalClipboardShortcutTests",
		),
		sitting(
			9,
			"copy a file and a picture, then press Command + V in a pane and see their paths",
		),
	),
	"EWS-config-merge": suites("SettingsConfigMergeTests"),
	"EWS-config-path": and(
		suites("SettingsConfigPathTests"),
		...halfWaits("EWS-config-path"),
		sitting(
			9,
			"choose another font in Settings, then see it in the file under Application Support and the other 2 files as they were",
		),
	),
	"EWS-config-preserved-spelling": suites("SettingsConfigMergeTests"),
	"EWS-config-reload-debounce": suites(
		"SettingsThemeCatalogTests",
		"SettingsWindowLifecycleTests",
	),
	"EWS-config-window-save-state": {
		...and(
			suites("SettingsConfigMergeTests"),
			...(drive("EWS-config-window-save-state").waits ?? []),
		),
		text: {
			contract:
				"Windows come back by default, and Settings leaves the user's window-save-state line",
			fixture:
				"config.yen with `window-save-state = never` and a Settings save; then a config.yen without the key, a Settings save and a relaunch with two windows",
			expected:
				"`never` stays and no line is added; without the key both windows restore with tabs, splits and positions.",
		},
	},
	"EWS-copy-on-select": {
		...and(
			suites("CopyOnSelectClipboardTests"),
			`run ${RELEASE_GATE}`,
			sitting(
				9,
				"select text in a terminal and in the Scratchpad, and paste each in another app",
			),
		),
		tests: {
			"tests/169-copy-on-select-compat.test.ts": [
				"passes when true resolves to both and false to none",
			],
		},
	},
	"EWS-design-tokens": {
		tests: {
			"tests/414-native-design-tokens.test.ts": [
				"YEN's own views name the system accent only in the definition",
				"the brand color marks brand surfaces only",
				"only the border presets, which the user picks from, are hex colors",
				"text takes its size from a YENTypography role",
			],
		},
	},
	"EWS-dictation-cross-app": suites(
		"DictationPasteEventTests",
		"DictationTests",
	),
	"EWS-dictation-finalization": suites("DictationTests"),
	"EWS-dictation-hold": person(
		5,
		"hold Option + Space, say a sentence, and see the words once at the prompt and in TextEdit",
	),
	"EWS-dictation-live-preview": suites("DictationTests"),
	"EWS-dictation-matrix": runs("scripts/native/02-dictation-live-matrix.sh"),
	"EWS-dictation-microphone": and(
		suites(
			"DictationAudioDeviceMonitorTests",
			"DictationInputDeviceOptionsTests",
			"DictationTwoDeviceSwitchTests",
		),
		byHand(
			1,
			"put the headset away while dictating, and see the session stop and the words so far at the prompt",
		),
	),
	"EWS-dictation-one-recognizer": suites("DictationTests"),
	"EWS-dictation-opt-in": {
		...and(
			suites("DictationTests", "SettingsShellControlsTests"),
			sitting(
				5,
				"with Dictation off press Option + Space at a prompt, and see the shell receive it",
			),
		),
		tests: {
			"tests/357-dictation-opt-in.test.ts": [
				"the launch path starts Dictation only behind the stored choice",
				"the hotkey and the menu bar item do nothing while Dictation is off",
				"Settings turns Dictation on and off and disables the other rows while off",
			],
		},
	},
	"EWS-dictation-permissions": suites("DictationTests"),
	"EWS-dictation-secure-input": suites("DictationTests"),
	"EWS-dictation-translate": suites(
		"DictationTests",
		"DictationTranslationPreferencesTests",
	),
	"EWS-dictation-troubleshooting": person(
		11,
		"follow each line of the troubleshooting table and see it help",
	),
	"EWS-directional-split": and(
		suites(
			"DirectionalSplitShortcutTests",
			"SplitFocusClickHitTestingTests",
			"SplitTreeTransitionTests",
			"TerminalSplitDropZoneTests",
		),
		sitting(
			9,
			"drag a pane header to the top drop zone, and see the pane move there",
		),
	),
	"EWS-experimental-switches": person(
		2,
		"look at Experimental and at the menu bar, and see both switches off and no YEN item",
	),
	"EWS-file-browser-archive-passphrase": {
		tests: {
			"tests/365-yazi-extract-helper.test.ts": [
				"an encrypted archive fails without a prompt and leaves nothing behind",
			],
		},
		text: {
			contract: "An encrypted archive is refused without a prompt",
			fixture: "An encrypted zip given to the bundled extract helper",
			expected:
				"The helper fails, says that encrypted archives are not supported, asks for nothing and leaves no file.",
		},
	},
	"EWS-file-browser-config": {
		tests: {
			"tests/342-yazi-edit-handoff.test.ts": [
				"gives micro its session flags before the file",
			],
			"tests/438-file-browser-external-calls.test.ts": [
				"the config files parse",
				"each plugin a key, previewer or preloader runs is bundled or built in",
				"each bundled plugin folder has a main.lua",
			],
			"tests/570-browse-wrapper.test.ts": [
				"runs the bundled Yazi on the bundled config, whatever the user's shell sets",
				"stops with a message when the bundled config is missing",
			],
		},
		text: {
			fixture:
				"This checkout's yazi-config folder and wrappers in the bundle's folder shape, with a stand-in yazi and micro that record their arguments and environment",
			expected:
				"`browse` runs the bundled Yazi with YAZI_CONFIG_HOME at the bundled folder, even when the user's shell sets another; the config files parse; each plugin they name is bundled or built in; `yen-yazi-edit` passes the micro flags.",
		},
	},
	"EWS-file-browser-open": drive("EWS-file-browser-open"),
	"EWS-help-about": person(
		9,
		"open YEN Help and About YEN, and see the guide and the version",
	),
	"EWS-login-item": person(
		2,
		"turn Open YEN at Login on and off, and see YEN come and go in Login Items",
	),
	"EWS-notification-names": {
		tests: {
			"tests/262-cli-app-boundary.test.ts": [
				"that `yen pane` posts is the one the app listens to",
				"of the build hook are in step with the app",
			],
		},
	},
	"EWS-notify-alert-sound": suites(
		"AlertSoundTests",
		"SettingsNotificationSoundControlsTests",
		"SettingsShellControlsTests",
		"SettingsSoundsStateTests",
	),
	"EWS-notify-command-finish": and(
		suites("SettingsConfigMergeTests"),
		sitting(
			9,
			"run `sleep 12` in an unfocused window, and see the notification",
		),
	),
	"EWS-notify-routing": suites(
		"ServiceNotificationPayloadTests",
		"ServiceNotificationResponseRoutingTests",
	),
	"EWS-notify-sound-ids": suites("AlertSoundTests"),
	"EWS-notify-while-active": and(
		suites("ServiceNotificationPayloadTests"),
		sitting(
			9,
			"with YEN active raise a General notification, hear the sound and see no banner",
		),
	),
	"EWS-palette-jump-targets": suites(
		"TerminalCommandPaletteJumpTargetsModelTests",
	),
	"EWS-palette-open-search": person(
		4,
		"type in the palette, press Escape, and see the pane take typing",
	),
	"EWS-pane-labels": drive("EWS-pane-labels"),
	"EWS-pane-style": drive("EWS-pane-style"),
	"EWS-panel-motion": person(
		9,
		"show the Quick Terminal and the floating sidebar with Reduce Motion off and on",
	),
	"EWS-reset-all": and(
		suites("SettingsShellControlsTests"),
		sitting(
			9,
			"confirm Reset All Settings, and see the theme, the border, the login item and the microphone back at their defaults",
		),
	),
	"EWS-reset-rollback": and(
		suites("WindowBorderPreferencesTests"),
		sitting(
			9,
			"make config.yen read-only, reset, and see the error and each earlier value",
		),
	),
	"EWS-restore-default-shortcuts": suites("SettingsShellControlsTests"),
	"EWS-scratchpad": person(
		9,
		"type, select and resize in the Scratchpad, and see the line and the size after a relaunch",
	),
	"EWS-settings-last-pane": drive("EWS-settings-last-pane"),
	"EWS-settings-lifetime": {
		...and(suites("UtilityWindowLifecycleTests"), `run ${MEMORY_SCRIPT}`),
		text: {
			fixture:
				"A Debug build with the candidate's host inputs, because script 27's benchmark compiles only there; open and close Settings 20 times or more in each mode",
		},
	},
	"EWS-settings-panes": drive("EWS-settings-panes"),
	"EWS-settings-status-notice": drive("EWS-settings-status-notice"),
	"EWS-settings-toggle": person(
		2,
		"press Command + , twice and once with a menu open, and see 1 Settings window at most",
	),
	"EWS-shift-optional-symbols": outside(
		"EWS-shift-optional-symbols",
		suites("AppMenuShortcutControllerTests"),
	),
	"EWS-shortcut-conflicts": and(
		suites("ConflictShortcutCacheTests"),
		sitting(
			9,
			"click Open Keyboard Settings, and see System Settings open there",
		),
	),
	"EWS-shortcut-recorder": suites("KeyRecorderBehaviorTests"),
	"EWS-shortcut-writes": suites(
		"AppMenuShortcutControllerTests",
		"SettingsConfigMergeTests",
		"SettingsKeyboardStateTests",
	),
	"EWS-shortcuts-list": suites("SettingsShortcutsCatalogTests"),
	"EWS-smoke": {
		...runs(COPY_SCRIPT, "scripts/native/01-macos-smoke.sh", LAUNCH_SCRIPT),
		text: {
			fixture:
				"18-make-verify-copy.sh copy of the candidate for script 33; 01-macos-smoke.sh takes no app and tests the checkout's own build",
		},
	},
	"EWS-split-layouts": {
		...and(
			suites("LayoutPresetTests"),
			...(drive("EWS-split-layouts").waits ?? []),
		),
		text: {
			expected:
				"Quad turns the focused pane into four, so the window has five, and one undo restores two; Single Pane changes nothing on the first press and collapses on the second; the press while Settings is key is ignored.",
		},
	},
	"EWS-tab-sidebar-metadata": suites(
		"HelperProcessTests",
		"TabSidebarMetadataTests",
	),
	"EWS-tab-sidebar-modes": drive("EWS-tab-sidebar-modes"),
	"EWS-theme-catalog": outside(
		"EWS-theme-catalog",
		suites("SettingsConfigMergeTests", "SettingsThemeCatalogTests"),
	),
	"EWS-theme-preview-cache": suites("ThemePreviewCacheTests"),
	"EWS-theme-repair": suites("ThemeConfigRepairTests"),
	"EWS-token-limit-alerts": suites("TokenLimitAlertsTests"),
	"EWS-token-menu": drive("EWS-token-menu"),
	"EWS-token-plan-limits": suites("TokenPlanUsageTests"),
	"EWS-update-ui": and(
		person(
			13,
			"in the copy that calls itself 1.999, see the capsule and the menu badge, press Download and Restart to Update in its section, and see the new version",
		),
		"run scripts/manual/38-check-update-menu.sh",
		`run ${SIGNING_CHECK}`,
		"run scripts/manual/17-verify-sparkle-delta-dryrun.sh",
	),
	"EWS-wallpaper": {
		...drive("EWS-wallpaper"),
		text: {
			fixture:
				"Verify copy with Moving Wallpaper on and a synthetic H.264 clip assigned in its preferences, which is what Choose File… stores, so the group does not press Choose File…; Per Desktop mode; Remove. The guest sitting presses Choose File… once",
		},
	},
	"EWS-wallpaper-replug": {
		waits: [
			byHand(
				2,
				"unplug and replug the second display, and see each clip back on its own desktop",
			),
		],
	},
	"EWS-window-rules": and(
		suites("NativeFullscreenTransitionTests"),
		...(drive("EWS-window-rules").waits ?? []),
	),
	"EWS-window-toasts": suites("TerminalToastPayloadTests"),
	"EWS-workspace-pill": and(
		suites("WorkspaceTabPillTests"),
		sitting(
			9,
			"hold Command with 2 tabs, one of 3 panes, and see the 3 and both shortcuts",
		),
	),
	"EWS-worktree-naming": suites(
		"SplitPaneWorktreeLabelRulesTests",
		"SplitPaneWorktreeLabelStoreTests",
	),
};

const INVENTORY: Record<string, Ruling> = {
	"IAC-app-intents-applescript": {
		...and(
			suites("IntentPermissionTests"),
			"run scripts/manual/15-verify-applescript.sh",
			sitting(10, "run each YEN action once in Shortcuts"),
		),
		text: {
			contract: "App Intents and AppleScript commands work",
			expected:
				"Every intent and command that rebuild/rows/baseline-yen.jsonl lists as reachable runs; perform action stays limited to its allowlist.",
		},
	},
	"IAC-cli-repair-scripts": {
		tests: {
			"tests/117-cli-diagnostics-contract.test.ts": [
				"diagnose recommends the resolved local-build CLI path instead of a bare yen init command",
				"fix removes invalid config entries and keeps remediation on the resolved CLI path",
			],
		},
		waits: [rowWait("rr-repair"), rowWait("rr-repair-control")],
		text: {
			check: "automated",
			fixture:
				"A guest clone with 2.000 installed and no `yen` on the PATH; its home holds a config.yen with invalid `cli:` lines, a file at each path that the cache script names and a marker beside it.",
			expected:
				"diagnose-yen-cli.sh names the CLI it found and changes nothing, and with --fix removes only the invalid line and keeps a backup; clear-app-cache.sh clears only YEN's state and restores config.yen.",
		},
	},
	"IAC-clipboard-confirmation": person(
		9,
		"answer the clipboard question with Deny and with Allow",
	),
	"IAC-global-keybind": {
		...person(
			5,
			"press Control + Backtick from Finder twice, and see the Quick Terminal come and go",
		),
		text: { expected: "The keybind shows and hides the Quick Terminal." },
	},
	"IAC-locale-palette": {
		...drive("IAC-locale-palette"),
		// The engine translates these titles for its Linux app only, because the
		// Mac app has no other translated words.
		text: {
			contract: "The palette stays in one language on a Mac set to German",
			expected:
				"The engine's command titles appear in English like every other row, and no title shows the upstream product name.",
		},
	},
	"IAC-native-lanes": {
		tests: {
			"tests/139-swift-suite-allowlist.test.ts": [
				"every compiled Swift suite is in a run list",
			],
		},
		...runs(
			"scripts/rebuild/50-native-lanes.ts --lane native-fast",
			"scripts/rebuild/50-native-lanes.ts --lane native-component-slice",
		),
		text: {
			contract: "The native lanes run every suite with no failure",
			fixture:
				"The two lanes of scripts/rebuild/lib/native-lanes.ts on a Debug build of the commit that ships",
			expected:
				"Every test of both lanes passes or names why it was skipped; tests/139 holds every suite to a lane.",
		},
	},
	"IAC-renderer-text": {
		...runs("scripts/rebuild/129-render-compare.ts"),
		text: {
			contract: "Text renders with the engine's glyphs, widths and styles",
			expected:
				"Every cell shows the same glyph, width and style as the same transcript in Ghostty at the engine pin, and no fallback box appears where Ghostty draws a glyph.",
		},
	},
	"IAC-right-click-selection": {
		...drive("IAC-right-click-selection"),
		// Copy on Select is on by default, so a click that selected the word would
		// replace the clipboard just before the person chooses Paste.
		text: {
			contract: "Right-click opens the menu and keeps the selection",
			expected:
				"No word is selected and the menu offers Paste without Copy; with all the text selected, it stays selected and the menu offers Copy.",
		},
	},
	"IAC-secure-keyboard-entry": {
		...person(
			9,
			"choose Secure Keyboard Entry twice and ask for a password, and see the mark come and go",
		),
		text: {
			expected:
				"The item toggles secure input and shows its state; the password prompt turns it on by itself.",
		},
	},
	"IAC-services-open-documents": person(
		9,
		"use both Services on a folder and drop it on the Dock icon, and see 3 shells there",
	),
	"IAC-terminal-inspector": drive("IAC-terminal-inspector"),
	"IAC-thumbnail-helpers": {
		tests: {
			"tests/261-thumbnail-helpers.test.ts": [
				"writes a PNG in the shape of its input",
				"fails on a malformed, an empty and a missing file and writes nothing",
			],
		},
	},
	"IAC-undo-timeout-default": drive("IAC-undo-timeout-default"),
};

export const RULINGS: Record<string, Ruling> = {
	...SESSIONS,
	...PRIVACY,
	...SHELL,
	...WORKSPACE,
	...INVENTORY,
};

/** Text of rows that another generator judges. */
const TEXT: Record<string, NonNullable<Ruling["text"]>> = {
	"EPV-artifact-fingerprints": {
		expected: "The scan exits 0 and reads Contents/Resources/bin/yen.",
	},
	"EID-xtversion": {
		expected:
			"Reply is `ESC P >| yen <version> ESC \\`, with YEN_VERSION in the engine's three parts: 1.0.313 for 1.313 and 2.0.0 for 2.000.",
	},
	"EID-yen-version": {
		expected:
			"YEN_VERSION is the bundle's version and equals TERM_PROGRAM_VERSION.",
	},
	"EWS-config-launch-no-write": {
		check: "automated",
		fixture:
			"config.yen whose values differ from the Settings defaults and whose theme loads; launch with no Settings window",
	},
	"IAC-config-file-compat": {
		contract: "A 1.313 config.yen loads with the values it sets",
		expected:
			"`+show-config` prints the font, the theme, the keybinding after the invalid line and the value of the include; `+validate-config` names the invalid line; a launch lives and keeps the file.",
	},

	"ESS-explicit-command-stays-ephemeral": {
		fixture:
			"The candidate as com.yenchat.yen in a disposable user with Keep Sessions Running on; AppleScript `new window` with a surface configuration whose command is `/bin/sleep 600`",
		expected:
			"The pane is not in `yen sessions list`, and no socket exists for its UUID.",
	},
	"ESS-default-off-in-other-identities": {
		expected:
			"No zmx process is a descendant of the copy, no socket appears in the session directory, and the shell's process chain is login then the shell.",
	},
};

function judgeWaits(judge: EssJudge): string[] {
	const by = judge.by.map(({ run }) => runWait(run));
	return [...by, ...(judge.waits ? [`person: ${judge.waits.person}`] : [])];
}

/** The runs, and the person, that each row of a guest generator waits for while it is pending. */
export function runWaits(): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const table of [
		ESS_JUDGES,
		ECA_JUDGES,
		EPV_JUDGES,
		PANE_JUDGES,
		PANE_EPV_JUDGES,
		WATCH_JUDGES,
		SD_JUDGES,
		...Object.values(GT_JUDGES),
	])
		for (const [id, judge] of Object.entries(table))
			out[id] = [...new Set([...(out[id] ?? []), ...judgeWaits(judge)])];
	for (const id of Object.keys(RUNTIME_CAPTURE_JUDGES))
		out[id] = [
			"run scripts/rebuild/102-guest-runtime-capture.ts --run --app candidate",
		];
	for (const id of Object.keys(CONFIG_JUDGES))
		out[id] = ["run scripts/rebuild/98-guest-config.ts --run"];
	for (const id of Object.keys(RECORD_ROWS))
		out[id] = ["run scripts/rebuild/123-guest-queue.ts"];
	return out;
}

/** Every suite the native lanes run. */
export function laneSuites(root: string): Set<string> {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	return new Set(
		LANES.flatMap((lane) => treeInvocations(lane, read))
			.flatMap((inv) => inv.only_testing)
			.map((id) => id.split("/")[1] as string),
	);
}

/** Why the guide has no place where a person does this wait; empty when it has. */
function placeFindings(wait: string, root: string): string[] {
	const [, kind, n, mac] =
		/^person: (step|check) (\d+) (?:of the sitting|(on this Mac)): .{20,}$/.exec(
			wait,
		) ?? [];
	if (!kind || (kind === "check") !== Boolean(mac))
		return [`"${wait}" names no step of the guide`];
	const guide = readFileSync(join(root, "_docs/16-rebuild.md"), "utf8");
	const title = mac
		? "Checks by hand on this Mac"
		: "One sitting at the guest's screen";
	const section = guide.split(`\n### ${title}\n`)[1]?.split(/\n##+ /)[0] ?? "";
	if (section.includes(`\n**${n}. `)) return [];
	return [
		mac
			? `the guide has no check ${n} on this Mac`
			: `the sitting has no step ${n}`,
	];
}

/** The runs without a plan whose record ends their wait; the others are in `HAND_RUNS`. */
const OWN_RECORD = [
	RELEASE_GATE,
	SIGNING_CHECK,
	LAYOUT_SCRIPT,
	COPY_SCRIPT,
	LAUNCH_SCRIPT,
	MEMORY_SCRIPT,
	"scripts/rebuild/98-guest-config.ts",
	"scripts/rebuild/102-guest-runtime-capture.ts",
	"scripts/rebuild/123-guest-queue.ts",
	"scripts/06-verify-download-links.sh",
	"tests/10-production.prod.ts",
];

/** Why a wait names nothing that can end it; empty when it does. */
export function waitFindings(
	wait: string,
	root: string,
	lanes: Set<string>,
): string[] {
	const [kind = "", name = ""] = wait.split(" ");
	if (kind.startsWith("person")) return placeFindings(wait, root);
	if (kind === "suite")
		return lanes.has(name) ? [] : [`no native lane runs ${name}`];
	if (kind !== "run") return [`"${wait}" is no run, suite or person`];
	const path = join(root, name);
	if (!existsSync(path)) return [`${name} does not exist`];
	const group = / --group (\S+)$/.exec(wait)?.[1];
	if (group) return GROUPS[group] ? [] : [`no group is named ${group}`];
	const plan = / --(?:run|lane) (\w\S+)$/.exec(wait)?.[1];
	if (!plan)
		return HAND_RUNS.includes(name) || OWN_RECORD.includes(name)
			? []
			: [`no record can end "${wait}"`];
	const known = new RegExp(`["']?${plan}["']?\\s*[:,;]`);
	const sources = [
		path,
		...[
			"guest-tests",
			"guest-rows",
			"guest-pane-contracts",
			"guest-telemetry-watch",
			"guest-session-dir",
			"guest-sessions-plan",
			"native-lanes",
			"guest-auto",
			"guest-config-path",
		].map((lib) => join(root, `scripts/rebuild/lib/${lib}.ts`)),
	];
	return sources.some((s) => known.test(readFileSync(s, "utf8")))
		? []
		: [`no plan is named ${plan}`];
}

/** Each cited test title that its file does not hold. */
export function testFindings(ruling: Ruling, root: string): string[] {
	return Object.entries(ruling.tests ?? {}).flatMap(([file, titles]) => {
		if (!existsSync(join(root, file))) return [`${file} does not exist`];
		const text = readFileSync(join(root, file), "utf8");
		return titles
			.filter((t) =>
				file.endsWith(".swift")
					? !text.includes(`@Test func ${t}(`)
					: !text.includes(`"${t}"`),
			)
			.map((t) => `${file} has no test "${t}"`);
	});
}

function laneOutcome(tests: LaneTest[]): LaneOutcome {
	const others = tests.filter((t) => t.result !== "passed");
	return {
		passed: tests.length - others.length,
		others: Object.fromEntries(
			others.map(({ suite, test, result, reason }) => [
				`${suite}/${test}`,
				{ result, reason },
			]),
		),
	};
}

/** The lane record of one or more captures (`50-native-lanes.ts`): a suite counts when each of its tests passed. */
export function nativeRecord(
	commit: string,
	hostInputs: string,
	captures: { lane: string; tests: LaneTest[] }[],
): NativeRecord {
	const results = new Map<string, string[]>();
	for (const { suite, result } of captures.flatMap((c) => c.tests)) {
		const name = suite.split("/")[0] as string;
		results.set(name, [...(results.get(name) ?? []), result]);
	}
	return {
		commit,
		host_inputs: hostInputs,
		lanes: Object.fromEntries(
			captures.map((c) => [c.lane, laneOutcome(c.tests)]),
		),
		suites: Object.fromEntries(
			[...results]
				.filter(([, all]) => all.every((r) => r === "passed"))
				.map(([name, all]) => [name, all.length]),
		),
	};
}

/**
 * The waits for a whole lane that the record ends: tests passed, and each other
 * test was skipped for a reason.
 */
export function laneEnds(native: NativeRecord | null): Ends {
	return Object.fromEntries(
		Object.entries(native?.lanes ?? {})
			.filter(
				([, { passed, others }]) =>
					passed > 0 &&
					Object.values(others).every(
						(t) => t.result === "skipped" && (t.reason ?? "") !== "",
					),
			)
			.map(([lane, { passed, others }]) => {
				const names = Object.keys(others);
				const skipped =
					names.length > 0
						? `, ${names.length} skipped with a reason: ${names.join(", ")}`
						: "";
				return [
					`run scripts/rebuild/50-native-lanes.ts --lane ${lane}`,
					{
						file: NATIVE_RECORD,
						by: `${lane} at ${native?.commit.slice(0, 8)}: ${passed} passed${skipped}`,
					},
				];
			}),
	);
}

/** The committed lane record, or null when its lanes ran on other sources than the candidate's. */
function readNativeRecord(root: string): NativeRecord | null {
	const path = join(root, NATIVE_RECORD);
	if (!existsSync(path)) return null;
	const record = JSON.parse(readFileSync(path, "utf8")) as NativeRecord;
	return record.host_inputs === readBuild(root).receipt.host_inputs.sha256
		? record
		: null;
}

/** Each piece of evidence that a ruling has: its file, and the words of the note. */
function proofs(
	ruling: Ruling,
	native: NativeRecord | null,
	ends: Ends,
): { file: string; text: string }[] {
	const out = Object.entries(ruling.tests ?? {}).map(([file, titles]) => ({
		file,
		text: `${file} (${titles.join("; ")})`,
	}));
	const waits = ruling.waits ?? [];
	const suites = waits.filter((w) => suiteEnded(w, native));
	if (suites.length > 0)
		out.push({
			file: NATIVE_RECORD,
			text: `${NATIVE_RECORD} (${suites.map((w) => w.slice("suite ".length)).join(", ")} at ${native?.commit.slice(0, 8)})`,
		});
	const byFile = new Map<string, string[]>();
	for (const { file, by } of waits.flatMap((w) => ends[w] ?? []))
		byFile.set(file, [...(byFile.get(file) ?? []), by]);
	for (const [file, by] of byFile)
		out.push({ file, text: `${file} (${by.join("; ")})` });
	return out;
}

const suiteEnded = (wait: string, native: NativeRecord | null): boolean =>
	wait.startsWith("suite ") &&
	(native?.suites[wait.slice("suite ".length)] ?? 0) > 0;

/** The outcome fields that a ruling gives its row. */
export function ruled(
	row: Row,
	ruling: Ruling,
	native: NativeRecord | null,
	ends: Ends = {},
): Row {
	const left = (ruling.waits ?? []).filter(
		(w) => !suiteEnded(w, native) && !(w in ends),
	);
	const found = proofs(ruling, native, ends);
	const proof = found.map((p) => p.text);
	const { waits_for: _, ...rest }: Row = { ...row, ...ruling.text };
	if (left.length === 0)
		return {
			...rest,
			status: "pass",
			evidence: "executed",
			candidate_evidence: [...new Set(found.map((p) => p.file))].join(", "),
			notes: `Proved by ${proof.join(", and ")}.`,
		};
	return {
		...rest,
		status: "pending",
		evidence: "source-inspected",
		candidate_evidence: null,
		notes:
			proof.length > 0 ? `Proved in part by ${proof.join(", and ")}.` : null,
		waits_for: left,
	};
}

/** One set's rows with every ruling applied and each pending row's wait. */
export function waitRows(
	rows: Row[],
	native: NativeRecord | null,
	ends: Ends = {},
	own: Record<string, Ends> = {},
): Row[] {
	const others = runWaits();
	return rows.map((row) => {
		const id = String(row.id);
		const ruling = RULINGS[id];
		if (ruling) return ruled(row, ruling, native, { ...ends, ...own[id] });
		const { waits_for: _, ...rest }: Row = { ...row, ...TEXT[id] };
		const left = (others[id] ?? []).filter((w) => !own[id]?.[w]);
		return row.status === "pending" ? { ...rest, waits_for: left } : rest;
	});
}

/** The runs that read what a release has published, so no row can end them before. */
const AFTER_PUBLICATION = new Map<unknown, string>([
	["EPV-signing-notarization", "run scripts/06-verify-download-links.sh"],
	["EPV-download-route", "run tests/10-production.prod.ts"],
]);

function notApplicable(row: Row): boolean {
	return (
		row.status === "not-applicable" &&
		typeof row.reason === "string" &&
		row.reason.trim() !== "" &&
		row.check === null &&
		row.fixture === null &&
		row.expected === null
	);
}

/** Every unresolved acceptance result except checks that require publication. */
export function openBeforeRelease(rows: Row[]): string[] {
	if (rows.length === 0) return ["no acceptance rows to check"];
	return rows.flatMap((row) => {
		if (row.status === "pass" || notApplicable(row)) return [];
		if (row.status !== "pending") return [`${row.id} has status ${row.status}`];
		const waits = row.waits_for;
		if (
			!Array.isArray(waits) ||
			waits.length === 0 ||
			waits.some((wait) => typeof wait !== "string" || !wait.trim())
		)
			return [`${row.id} waits for a wait that names it`];
		const deferred = AFTER_PUBLICATION.get(row.id);
		return waits
			.filter((wait) => wait !== deferred)
			.map((wait) => `${row.id} waits for ${wait}`);
	});
}

/** Every way the table and the rows fail to name what a pending row waits for. */
export function rowWaitFindings(rows: Row[], root: string): string[] {
	const lanes = laneSuites(root);
	const ids = new Set(rows.map((r) => String(r.id)));
	const others = runWaits();
	const out = Object.entries(RULINGS).flatMap(([id, ruling]) => [
		...(ids.has(id) ? [] : [`${id}: a ruling for no row`]),
		...(id in others ? [`${id}: two tables judge it`] : []),
		...testFindings(ruling, root).map((f) => `${id}: ${f}`),
	]);
	for (const row of rows) {
		const waits = (row.waits_for ?? []) as string[];
		const id = String(row.id);
		if (row.status !== "pending") continue;
		if (waits.length === 0) out.push(`${id}: pending and waits for nothing`);
		else if (
			row.check === "automated" &&
			(RULINGS[id]?.waits ?? waits).every((w) => w.startsWith("person"))
		)
			out.push(`${id}: automated, but only a person can judge it`);
		for (const w of waits)
			out.push(...waitFindings(w, root, lanes).map((f) => `${id}: ${f}`));
	}
	return out;
}

/** For each row of `HALVES`, the waits for its guest runs when their records stand and their facts hold. */
export function halfEnds(
	scf: ScfRow[],
	notStanding: Map<string, string>,
): Record<string, Ends> {
	return Object.fromEntries(
		Object.entries(HALVES).map(([id, by]) => {
			const { status } = essJudgment({ by }, scf, notStanding);
			const ended = status === "pass" ? by : [];
			return [
				id,
				Object.fromEntries(
					ended.map(({ run, facts }) => [
						runWait(run),
						{
							file: scf.find((r) => r.run === run)?.record ?? "",
							by: `${run}: ${facts.join(", ") || "the control stands"}`,
						},
					]),
				),
			];
		}),
	);
}

/** The facts that the committed guest records give for `HALVES`. */
function guestFacts(root: string): {
	scf: ScfRow[];
	notStanding: Map<string, string>;
} {
	const sessions = judgedInputs(root);
	const watch = watchInputs(readWatchRecords(root), signedCommit(root));
	const paths = pathInputs(root);
	const stands = checkAuto(root, []).status === 0;
	const auto = readRows(join(root, AUTO_ROWS)).map(
		(r) => ({ ...r, session: "app", stage: "run" }) as unknown as ScfRow,
	);
	return {
		scf: [...sessions.scf, ...watch.scf, ...paths.scf, ...auto],
		notStanding: new Map([
			...sessions.notStanding,
			...watch.notStanding,
			...paths.notStanding,
			...(stands
				? []
				: ([["au-script-candidate", "has findings in 13 --check"]] as const)),
		]),
	};
}

const readRows = (path: string): Row[] =>
	readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Row);

/** Each rows file of `WAIT_SETS` as the table gives it. */
export function waitWrites(
	root: string,
	hand = readHandRecord(root),
): { path: string; rows: Row[]; text: string }[] {
	const native = readNativeRecord(root);
	const ends = {
		...laneEnds(native),
		...gateEnds(readGatesRecord(root), readGateFacts(root)),
		...windowEnds(readWindowRecord(root), readWindowFacts(root)),
		...rowEnds(readRowRecords(root), readRowFacts(root)),
		...ranEnds(hand),
	};
	const { scf, notStanding } = guestFacts(root);
	const halves = halfEnds(scf, notStanding);
	const groups = personEnds(readPersonRecord(root), readWindowFacts(root));
	const seen = seenEnds(hand);
	const own = Object.fromEntries(
		[halves, groups, seen]
			.flatMap((all) => Object.keys(all))
			.map((id) => [id, { ...halves[id], ...groups[id], ...seen[id] }]),
	);
	return WAIT_SETS.map((name) => {
		const rows = waitRows(setRows(root, name), native, ends, own);
		return { path: setPath(root, name), rows, text: canonicalJsonl(rows) };
	});
}
