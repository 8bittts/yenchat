// Baseline defects (`_docs/16-rebuild.md` → Phase 1 exit records): one
// `baseline-defects` row (BDF) per wrong behavior of the 1.313 reference, of
// the engine library the rebuild adopts, or of the reference test record, so
// the candidate is neither blamed for it nor made to copy it by accident.
//
// Each row carries its proofs in `shown_by`, and this generator re-checks
// every proof it can offline:
//   - `line`: a line of a file at `app.commit` (git objects), of the
//     reference's generated tree, or of the checkout, holds the quoted text;
//     a generated-tree (`mirror`) file is read from the reference replay
//     (`lib/reference-replay.ts`) and must carry its `source-files` digest,
//     never from the checkout's generated tree, which follows later patches;
//     a `checkout` citation is about the current tree and reads it, and one
//     under `yen-terminal/ghostty/` proves what a later patch made there;
//   - `search`: a fixed-string search of the reference's compiled Swift
//     files, in the replay, or of the checkout's Swift files under a folder,
//     finds exactly the listed lines;
//   - `rows`: a clause matches exactly `count` rows of a registered set;
//   - `field`: a committed JSON file holds the value at the given keys;
//   - `rule`: a claim stated as a rule over committed run records
//     (`lib/kept-latest-pane.ts`, `lib/icon-record-rule.ts`), so a renewed
//     record needs no source edit;
//   - `resolver`: the static `yen web` target resolver
//     (`lib/web-target.ts`) run on the CLI of the reference, read from the
//     reference replay, or of the checkout, from a bundle with a given name
//     and executable built in a temporary folder; it targets that executable
//     (`own`) or nothing (`none`).
// A `command` proof records a command and its output that cannot run offline.
// A row with no proof, a failed proof, or a touched or linked ID that no set
// holds fails the generator. The rows record; no fix lands here.
//
// Usage: bun scripts/rebuild/72-baseline-defects.ts [--check]
//   Without the reference replay cache it fails and names the command that
//   prepares it.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	isRetiredRow,
	RETIRED_STATUS,
	readDecisions,
} from "../lib/rebuild-decisions";
import { appCommit } from "./60-persisted-state";
import { ruleMatches } from "./70-inventory-coverage";
import { PREREQS } from "./73-manual-prerequisites";
import { allRows, setRows, writeOrCheck } from "./lib/exit-data";
import { gitShow, REPO_ROOT } from "./lib/host";
import { iconRecordProblems } from "./lib/icon-record-rule";
import { keptLatestPaneProblems } from "./lib/kept-latest-pane";
import { referenceReplayRoot, replayBytes } from "./lib/reference-replay";
import { readCliLib, staticWebTarget } from "./lib/web-target";

export const BDF_ROWS = "rebuild/rows/baseline-defects.jsonl";
export const BDF_RECORD = "rebuild/exit/baseline-defects.json";

export type Proof =
	| {
			kind: "line";
			root: "app" | "mirror" | "checkout";
			path: string;
			line: number;
			text: string;
	  }
	| {
			kind: "search";
			root: "mirror" | "checkout";
			dir: string;
			text: string;
			matches: string[];
	  }
	| { kind: "rows"; set: string; where: Record<string, unknown>; count: number }
	| { kind: "field"; path: string; keys: (string | number)[]; equals: unknown }
	| { kind: "command"; command: string; output: string }
	| { kind: "rule"; rule: "kept-latest-pane" | "icon-record" }
	| {
			kind: "resolver";
			root: "app" | "checkout";
			bundle: string;
			executable: string;
			target: "own" | "none";
	  };

const APP_ICON = "macos/Sources/Features/Custom App Icon";
/** The checkout's generated tree: a `checkout` citation under it proves a later patch, not 1.313. */
const TREE = "yen-terminal/ghostty";
const OVERLAY = "yen-terminal/overlays/macos/Sources";
const SOUND = `${OVERLAY}/Helpers/NotificationSoundManager.swift`;
const SMOKE = "scripts/native/01-macos-smoke.sh";
const NATIVE = "rebuild/native-tests.json";
const FAST = ["lanes", 0];
const PANE_FINDING = ["measurements", "finding_reset_osc133_resize"];
const PROBES = "rebuild/guest/probes";
const ZSH_INTEGRATION =
	"yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh";
const BASH_INTEGRATION =
	"yen-terminal/customizations/shell-integration/bash/yen-integration.bash";
/** The CLI files of the first-prompt fix that the fixed guest probes ran. */
const FIXED_COMMON_SHA256 =
	"fc8341d039141d70a37d6e6135c3f78db0411b3cdeeb9a0784c54a41f4881143";
const FIXED_IDENTITY_SHA256 =
	"a1194403ae23bb6d136def48dfb221eaf39a3d33356df87d7177bdca34d09db9";

/** The reviewed defects. Each proof is re-checked on every run. */
/**
 * The fields of a defect row whose surface a product decision removed: the
 * row stays as history, not-applicable through the decision.
 */
function retiredBy(id: string): Row {
	const decision = readDecisions(REPO_ROOT).find((d) => d.id === id);
	if (!decision) throw new Error(`no decision ${id} in rebuild/decisions.json`);
	return { reason: decision.reason, retirement: id, status: RETIRED_STATUS };
}

export const DEFECTS: Row[] = [
	{
		action: "fix",
		defect:
			"Two 1.313 paths fight over the CustomYENIcon preference: AppDelegate stores the applied icon name there as a cache, and the Dock tile plug-in's appIcon getter deletes that key on every read, at plug-in load and at each icon-change notice. After the plug-in runs, AppDelegate's cache misses, so a custom macos-icon is applied to the bundle again at the next launch.",
		evidence: "source-inspected",
		id: "BDF-app.icon-cache-key-removed",
		links: ["UPF-pref.custom-icon-v1"],
		notes:
			"The operator ruled this a defect to fix and accepted the candidate's change: AppDelegate reads and writes its cache under CustomYENIconApplied, which the plug-in does not delete, and no overlay source names CustomYENIcon. Every guest launch kept macos-icon = official, for which the cache is cleared, so no run shows a cache that survives the plug-in: the repeated setIcon of 1.313, and its absence in the candidate, are read from the source.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 1302,
				text: 'UserDefaults.standard.string(forKey: "CustomYENIcon")',
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 1332,
				text: 'UserDefaults.standard.set(appIconName, forKey: "CustomYENIcon")',
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 1325,
				text: 'UserDefaults.standard.string(forKey: "CustomYENIconApplied")',
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 1356,
				text: 'UserDefaults.standard.set(appIconName, forKey: "CustomYENIconApplied")',
			},
			{
				kind: "search",
				root: "checkout",
				dir: OVERLAY,
				text: '"CustomYENIcon"',
				matches: [],
			},
			{
				kind: "line",
				root: "mirror",
				path: `${APP_ICON}/Extensions/UserDefaults+AppIcon.swift`,
				line: 4,
				text: 'customIconKeyOld = "CustomYENIcon"',
			},
			{
				kind: "line",
				root: "mirror",
				path: `${APP_ICON}/Extensions/UserDefaults+AppIcon.swift`,
				line: 11,
				text: "removeObject(forKey: Self.customIconKeyOld)",
			},
			{
				kind: "line",
				root: "mirror",
				path: `${APP_ICON}/DockTilePlugin.swift`,
				line: 15,
				text: 'UserDefaults(suiteName: "com.yenchat.yen")',
			},
			{
				kind: "line",
				root: "mirror",
				path: `${APP_ICON}/DockTilePlugin.swift`,
				line: 29,
				text: "iconDidChange(yenUserDefaults.appIcon, dockTile: dockTile)",
			},
		],
		subject: "app",
		touches: [
			"UPS-pref.CustomYENIcon",
			"UPG-floor.pref.custom-icon-v1",
			"IAC-custom-app-icon",
			"IAC-dock-tile",
			"INV-dock-tile",
		],
	},
	{
		action: "fix",
		defect:
			"1.313 never writes the Dock tile icon record CustomYENIcon2: its only writer, AppIconUpdater.update, has no caller in the compiled sources. The plug-in therefore reads nothing, unless an older build stored a record, and resets the Dock tile to the bundle's icon.",
		evidence: "executed",
		id: "BDF-app.dock-tile-record-never-written",
		links: ["UPF-icon.colorized-v0"],
		notes:
			"The operator ruled this a defect to fix and accepted the candidate's change: updateAppIcon calls AppIconUpdater.update, which writes CustomYENIcon2, each time it applies an icon to the bundle, which is when the icon name or the build differs from the last one applied, not at every launch. The rule icon-record holds when every candidate launch of the guest CLI records stored the record and no 1.313 launch did; the cause icon-record of rebuild/guest/cli fixes its value, JSON null, because every fixture keeps macos-icon = official and AppIcon(config:) is nil for it. 1.313's DockTilePlugin decodes that record with try? JSONDecoder, which fails on null, so a rollback resets the tile to the bundle's icon, as with no record. No launch set another icon, so whether the Dock shows a custom icon after quit is unverified.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "mirror",
				path: `${APP_ICON}/AppIcon.swift`,
				line: 92,
				text: "UserDefaults.yen.appIcon = icon",
			},
			{
				kind: "search",
				root: "mirror",
				dir: "macos/Sources",
				text: "AppIconUpdater",
				matches: [`${APP_ICON}/AppIcon.swift:90`],
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 1349,
				text: "await AppIconUpdater().update(icon: AppIcon(config: config))",
			},
			{ kind: "rule", rule: "icon-record" },
		],
		subject: "app",
		touches: [
			"UPS-pref.CustomYENIcon2",
			"UPG-floor.icon.colorized-v0",
			"IAC-dock-tile",
			"INV-dock-tile",
		],
	},
	{
		action: "fix",
		defect:
			"1.313 deletes an unfocused-split-opacity line from config.yen on every Settings write, including one the user wrote by hand, although the engine still accepts the key.",
		evidence: "source-inspected",
		id: "BDF-app.split-opacity-line-dropped",
		links: ["UPF-config.split-opacity-drop"],
		notes:
			"The operator ruled this a defect to fix and accepted the candidate's change: no Settings source of the candidate names the key, so a Settings write keeps the line as written, and a unit test of the merge states it. No recorded run has written Settings over such a line, and no record shows that unit test run.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/Settings/ManagedConfigDocument.swift`,
				line: 144,
				text: 'if key == "unfocused-split-opacity" { continue }',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-terminal/overlays/macos/Tests/Settings/SettingsConfigMergeTests.swift",
				line: 1967,
				text: '"unfocused-split-opacity = 0.7",',
			},
			{
				kind: "search",
				root: "checkout",
				dir: `${OVERLAY}/Features/Settings`,
				text: '"unfocused-split-opacity"',
				matches: [],
			},
		],
		subject: "app",
		touches: [
			"UPG-floor.config.split-opacity-drop",
			"UPS-config.app-support",
			"EWS-config-preserved-spelling",
		],
	},
	{
		action: "fix",
		defect:
			"A 1.313 Debug or verify copy reads and writes the release app's Application Support folder com.yenchat.yen: the Scratchpad, the Settings config path and the background-image folder hard-code the name, and the engine joins its folder with the compiled bundle id com.yenchat.yen.",
		evidence: "source-inspected",
		id: "BDF-app.copies-share-release-folder",
		links: ["UPS-config.app-support", "UPS-app-support.scratchpad"],
		notes:
			"The operator ruled this a defect to fix and accepted the candidate's change: the Scratchpad, the Settings config path and the background-image folder follow the running bundle's identifier, and a copy whose identifier is not com.yenchat.yen hands the engine its own config path, which the engine then loads alone and opens for Open Config. The bundled CLI keeps update-seen-version and yen config reset deletes the config.yen in the folder of its own bundle's CFBundleIdentifier, and the engine joins its Application Support and Caches folders with the main bundle's identifier (the app-support-main-bundle patch), so +edit-config and +list-themes follow the copy too. The CLI and the engine take an identifier only when it is a plain one ([A-Za-z0-9.-]+, not . or ..), and the compiled com.yenchat.yen otherwise, so both name the same folder. Preferences stay per copy, because UserDefaults follows the running bundle's identifier. No recorded run launched a copy and looked at its folder.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/Scratchpad/ScratchpadStorage.swift`,
				line: 9,
				text: 'static let directoryName = "com.yenchat.yen"',
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/Scratchpad/ScratchpadStorage.swift`,
				line: 10,
				text: 'Bundle.main.bundleIdentifier ?? "com.yenchat.yen"',
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/Settings/SettingsController.swift`,
				line: 59,
				text: "/Library/Application Support/com.yenchat.yen/config.yen",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/Settings/SettingsController.swift`,
				line: 60,
				text: "Library/Application Support/\\(bundleIdentifier)/config.yen",
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/Settings/TerminalBackgroundImageStore.swift`,
				line: 88,
				text: '"Library/Application Support/com.yenchat.yen",',
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/Settings/TerminalBackgroundImageStore.swift`,
				line: 91,
				text: '"Library/Application Support/\\(bundleIdentifier)",',
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/App/AppDelegate.swift`,
				line: 265,
				text: '} else if Bundle.main.bundleIdentifier == "com.yenchat.yen" {',
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/commands/core/update",
				line: 10,
				text: "Library/Application Support/com.yenchat.yen/update-seen-version",
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/commands/core/config",
				line: 11,
				text: 'config_path="${HOME}/Library/Application Support/com.yenchat.yen/config.yen"',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/common.sh",
				line: 61,
				text: "/usr/bin/plutil -extract CFBundleIdentifier raw -expect string",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/common.sh",
				line: 65,
				text: '[[ ! "${id}" =~ ^[A-Za-z0-9.-]+$ || "${id}" == "." || "${id}" == ".." ]]',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/commands/core/update",
				line: 10,
				text: "$(yen_app_support_dir)/update-seen-version",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/commands/core/config",
				line: 12,
				text: 'config_path="$(yen_app_support_dir)/config.yen"',
			},
			{
				kind: "line",
				root: "checkout",
				path: "scripts/lib/patches/app-support-main-bundle.new",
				line: 3,
				text: "&.{ base_dir, mainBundleId(), sub_path },",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/src/cli/edit_config.zig`,
				line: 83,
				text: "configpkg.preferredDefaultFilePath(alloc)",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/build_config.zig",
				line: 58,
				text: 'pub const bundle_id = "com.yenchat.yen";',
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/os/macos.zig",
				line: 145,
				text: "base_dir, build_config.bundle_id, sub_path",
			},
		],
		subject: "app",
		touches: [
			"UPG-app-support.backgrounds",
			"UPG-app-support.scratchpad",
			"UPG-config.app-support",
			"EWS-scratchpad",
		],
	},
	{
		action: "keep",
		defect:
			"The notification sound migrations that their comment calls one-time keep no completion marker: they run at the first sound-manager load of every run, and the selection migrations run again on each system sound refresh. The selection pass also turns any stored value it cannot parse into silence.",
		evidence: "source-inspected",
		id: "BDF-app.sound-migrations-rerun",
		links: [
			"UPF-pref.global-volume",
			"UPF-pref.retired-custom-sounds",
			"UPF-pref.sound-bare-names",
		],
		notes:
			"No user effect was found for any value 1.313 writes, because each pass leaves a migrated value unchanged; keep the reruns unless an UPG-floor row needs a marker.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: SOUND,
				line: 172,
				text: "migrateGlobalVolume()",
			},
			{
				kind: "line",
				root: "app",
				path: SOUND,
				line: 179,
				text: "One-time migration",
			},
			{
				kind: "line",
				root: "app",
				path: SOUND,
				line: 371,
				text: "migrated = Self.silentSelectionID",
			},
			{
				kind: "line",
				root: "app",
				path: SOUND,
				line: 390,
				text: "migrateLegacySelectionIdentifiersIfNeeded()",
			},
		],
		subject: "app",
		touches: [
			"UPG-pref.YENNotificationSound.any",
			"UPG-pref.YENNotificationVolume.any",
		],
	},
	{
		action: "fix",
		defect:
			"libghostty-vt 1.0.2: after a full reset (ESC c) and then OSC 133;A, resizing the terminal from 80x24 to 100x30 loses a scrollback search match that the same output without the reset keeps. This is a library defect for the direct backend, not a YEN defect.",
		evidence: "executed",
		id: "BDF-library.reset-osc133-resize-search",
		links: ["PAN-search"],
		notes:
			"Reproduced by the throwaway pane on a terminal with no PTY; the candidate's search must not lose the match, through an upstream fix or a host workaround. Whether the 1.313 engine pin has the same defect is unverified.",
		owner: "_docs/16-rebuild.md",
		shown_by: [
			{
				kind: "line",
				root: "checkout",
				path: "rebuild/pane/Sources/Pane/Script.swift",
				line: 161,
				text: '("reset-then-osc133", "\\u{1b}c\\u{1b}]133;A\\u{07}")',
			},
			{
				kind: "field",
				path: "rebuild/pane/evidence/report.json",
				keys: [...PANE_FINDING, "reset-then-osc133", "matches_before_resize"],
				equals: 1,
			},
			{
				kind: "field",
				path: "rebuild/pane/evidence/report.json",
				keys: [...PANE_FINDING, "reset-then-osc133", "matches_after_resize"],
				equals: 0,
			},
			{
				kind: "field",
				path: "rebuild/pane/evidence/report.json",
				keys: [...PANE_FINDING, "osc133-only", "matches_after_resize"],
				equals: 1,
			},
		],
		subject: "library",
		touches: ["PAN-search"],
	},
	{
		action: "keep",
		defect:
			"The native fast lane's receipt reads the Swift Testing line only, so it reported 1592 executed tests where the result bundle holds 1594; the two XCTest cases are not counted.",
		evidence: "executed",
		id: "BDF-test.fast-receipt-undercount",
		links: [],
		notes:
			"The Phase 3 lane gate (52-compare-native-lane.ts) compares identifiers from the result bundle, so the receipt count is not a gate.",
		owner: "_docs/09-quality.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: SMOKE,
				line: 317,
				text: "Test run with",
			},
			{
				kind: "field",
				path: NATIVE,
				keys: [...FAST, "receipts", 0, "logged_tests"],
				equals: 1592,
			},
			{
				kind: "field",
				path: NATIVE,
				keys: [...FAST, "receipts", 0, "result_tests"],
				equals: 1594,
			},
		],
		subject: "test-record",
		touches: [],
	},
	{
		action: "fix",
		defect:
			"The native fast lane's -only-testing list names DictationAudioEngineTapConfigurationTests twice.",
		evidence: "source-inspected",
		id: "BDF-test.duplicate-allowlist-entry",
		links: [],
		owner: "_docs/09-quality.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: SMOKE,
				line: 214,
				text: "-only-testing:YENTests/DictationAudioEngineTapConfigurationTests",
			},
			{
				kind: "line",
				root: "app",
				path: SMOKE,
				line: 215,
				text: "-only-testing:YENTests/DictationAudioEngineTapConfigurationTests",
			},
			{
				kind: "field",
				path: NATIVE,
				keys: [...FAST, "allowlist_duplicates", 0],
				equals: "YENTests/DictationAudioEngineTapConfigurationTests",
			},
		],
		subject: "test-record",
		touches: [],
	},
	{
		action: "operator",
		defect:
			"75 declared YENTests tests run in no lane of the reference: no -only-testing list selects them, so no gate ever executed them.",
		evidence: "executed",
		id: "BDF-test.unselected-tests",
		links: [],
		notes:
			"The not-executed set names each one with lane null; a later phase selects each in a lane or accepts the gap.",
		owner: "_docs/09-quality.md",
		shown_by: [
			{
				kind: "rows",
				set: "native-tests-not-executed",
				where: { lane: null, reason: "no lane selects it" },
				count: 75,
			},
			{
				kind: "field",
				path: NATIVE,
				keys: ["counts", "not_selected_by_any_lane"],
				equals: 75,
			},
		],
		subject: "test-record",
		touches: [],
	},
	{
		action: "keep",
		defect:
			"Nine dictation tests skipped in the reference fast lane because the test host had no microphone grant, so their bodies never ran.",
		evidence: "executed",
		id: "BDF-test.microphone-skips",
		links: ["MPR-privacy-grants"],
		notes:
			"A later lane may skip them again only for this reason; the manual prerequisite row lists them until a lane with the grant runs them.",
		owner: "_docs/09-quality.md",
		shown_by: [
			{
				kind: "rows",
				set: "native-tests-not-executed",
				where: {
					lane: "native-fast",
					result: "skipped",
					reason: "Test skipped: Microphone not granted*",
				},
				count: 9,
			},
			{
				kind: "field",
				path: NATIVE,
				keys: [...FAST, "counts", "skipped"],
				equals: 9,
			},
		],
		subject: "test-record",
		touches: [],
	},
	{
		action: "fix",
		defect:
			"The release arm64-only gate checks only the eleven Resources/bin tools, so a universal build of the app executable or the Dock tile plug-in binary would pass it.",
		evidence: "executed",
		id: "BDF-release.arm64-gate-skips-executables",
		links: ["INV-bundle-ungated-executables"],
		owner: "_docs/04-security.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "scripts/lib/required-app-bins.sh",
				line: 6,
				text: "REQUIRED_APP_BINS=(",
			},
			{
				kind: "rows",
				set: "bundle-paths",
				where: {
					arm64_only_gate: false,
					path: [
						"Contents/MacOS/yen",
						"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin",
					],
				},
				count: 2,
			},
		],
		subject: "release-pipeline",
		touches: ["IAC-bundle-arm64-only"],
	},
	{
		action: "fix",
		defect:
			"ColorizedYENIcon.swift replaces the renamed upstream file wholesale, but the replacement manifest does not pair it, so a vendor bump that edits the upstream file is not reported.",
		evidence: "executed",
		id: "BDF-release.unpaired-icon-overlay",
		links: ["INV-overlay-colorized-icon-unpaired"],
		notes:
			"The tracked host needs no pair; the candidate must not carry the gap.",
		owner: "_docs/05-infrastructure.md",
		shown_by: [
			{
				kind: "rows",
				set: "change-inputs",
				where: {
					copy_effect: "replaced",
					key: "overlay:macos/Sources/Features/Custom App Icon/ColorizedYENIcon.swift",
					pair: false,
				},
				count: 1,
			},
		],
		subject: "release-pipeline",
		touches: ["IAC-custom-app-icon"],
	},
	{
		action: "fix",
		defect:
			"The undo-timeout-default-preservation patch never applies: its marker matches 36 other lines, so the already-applied check passes without the patch, and 1.313 ships the unpatched call.",
		evidence: "executed",
		id: "BDF-release.vacuous-patch-marker",
		links: ["INV-patch-unused.undo-timeout-default-preservation"],
		notes:
			"The two cited lines show the unpatched call and one of the lines that already hold the marker text. The shipped app still gets the 5 s default from the engine: undo-timeout is a non-optional Duration, so yen_config_get always writes its value and returns true. The defect is the vacuous check, which the candidate must not carry. The patch plan no longer holds the patch, and patch-file.py now fails when an already-applied marker matches while the patch's old block is still there and its new block is not.",
		owner: "_docs/05-infrastructure.md",
		shown_by: [
			{
				kind: "rows",
				set: "change-inputs",
				where: {
					changed_files: 0,
					files: 0,
					key: "patch:undo-timeout-default-preservation",
				},
				count: 1,
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/YEN/Ghostty.Config.swift",
				line: 638,
				text: "_ = yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8)))",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/YEN/Ghostty.Config.swift",
				line: 646,
				text: "guard yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8))) else {",
			},
		],
		subject: "release-pipeline",
		touches: ["IAC-undo-timeout-default"],
	},
	{
		action: "fix",
		defect:
			"1.313 ships bash-preexec.sh, another project's MIT-licensed script, in its shell integration with no license notice: the file names its project and author but states no license, and no notice file, LICENSE line or notice check names it. The notice rule covered the engine, the vendored tools and the libraries and fonts the engine links, not third-party files in the engine's resources.",
		evidence: "executed",
		id: "BDF-app.bash-preexec-no-license-notice",
		links: ["BND-84df73ac7f1f"],
		notes:
			"Fixed on main after 1.313 by an entry in third-party-components.json pinned to the file's SHA-256, which puts the project's LICENSE.md at release 0.7.0 into ThirdPartyComponents.txt; tests/171-third-party-notices.test.ts fails when such a file has no entry or drifts from its pin. The fix ships with the next release; the candidate must ship the same notice.",
		owner: "_docs/04-security.md",
		shown_by: [
			{
				kind: "rows",
				set: "host-inherited",
				where: {
					license:
						"third-party (rcaloras/bash-preexec); the file states no license",
					path: "Contents/Resources/yen/shell-integration/bash/bash-preexec.sh",
				},
				count: 1,
			},
			{
				kind: "rows",
				set: "bundle-paths",
				where: {
					path: "Contents/Resources/yen/shell-integration/bash/bash-preexec.sh",
					sha256:
						"539ce1317850120403b85b3835c0bf92ee9b36b886101066c0ef643ac910db48",
				},
				count: 1,
			},
			{
				kind: "command",
				command:
					"git grep -c -i preexec 44849a16b55adeb85fdf7ef3fd8802f7babf747f -- yen-terminal/customizations/notices yen-terminal/customizations/third-party-components.json scripts/lib/third-party-notices.sh LICENSE; echo exit=$?",
				output: "exit=1",
			},
		],
		subject: "app",
		touches: ["UIF-d710c577d297", "BND-84df73ac7f1f"],
	},
	{
		action: "fix",
		defect:
			"1.313 ships three YEN-owned shell-integration files that state they are distributed under GPLv3, because they derive from Kitty's integration scripts: zsh/.zshenv, zsh/yen-integration and bash/yen.bash. No notice file, notice manifest entry or LICENSE line names them, the app's license is MIT, and the bundle holds the GPLv3 text only inside another component's section of ThirdPartyComponents.txt.",
		evidence: "executed",
		id: "BDF-app.gplv3-shell-integration-no-notice",
		links: ["BND-d6b517d0a24a", "BND-65112696f737", "BND-e5a6ead945b7"],
		notes:
			"Decided: three shell files derived from Kitty are GPLv3, and the rest of YEN is MIT. LICENSE, the terms and the public license lines carry that sentence. The shell headers stay. The GPLv3 text is not copied into ThirdPartyComponents.txt. The scan still gives a self-licensed header no entry. The candidate must ship the sentence.",
		owner: "_docs/04-security.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-terminal/customizations/shell-integration/zsh/.zshenv",
				line: 2,
				text: "distributed under GPLv3, so this file is also distributed under GPLv3.",
			},
			{
				kind: "line",
				root: "app",
				path: "yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
				line: 6,
				text: "This file is distributed under GPLv3.",
			},
			{
				kind: "line",
				root: "app",
				path: "yen-terminal/customizations/shell-integration/bash/yen-integration.bash",
				line: 4,
				text: "This file is distributed under GPLv3.",
			},
			{
				kind: "rows",
				set: "bundle-paths",
				where: {
					origin: "yen-owned",
					path: "Contents/Resources/yen/shell-integration/zsh/.zshenv",
				},
				count: 1,
			},
			{
				kind: "rows",
				set: "bundle-paths",
				where: {
					origin: "yen-owned",
					path: "Contents/Resources/yen/shell-integration/zsh/yen-integration",
				},
				count: 1,
			},
			{
				kind: "rows",
				set: "bundle-paths",
				where: {
					origin: "yen-owned",
					path: "Contents/Resources/yen/shell-integration/bash/yen.bash",
				},
				count: 1,
			},
			{
				kind: "command",
				command:
					"git grep -c -i -e shell-integration -e zshenv -e yen-integration -e 'yen\\.bash' -e \"kitty's\" 44849a16b55adeb85fdf7ef3fd8802f7babf747f -- yen-terminal/customizations/notices yen-terminal/customizations/third-party-components.json LICENSE; echo exit=$?",
				output: "exit=1",
			},
		],
		subject: "app",
		touches: ["BND-d6b517d0a24a", "BND-65112696f737", "BND-e5a6ead945b7"],
	},
	{
		action: "fix",
		defect:
			"A background-image PNG that fails to decode leaves the window with no terminal: the renderer treats a decode error as fatal (`try wuffs.png.decode`) while it only warns on an unreadable file, so renderer setup fails and the surface is never created.",
		evidence: "executed",
		id: "BDF-app.bad-background-no-pane",
		links: [],
		notes:
			"Seen in a guest reference run whose synthetic home held a PNG with a bad IDAT checksum; the window opened with no pane and no shell started. The fixture image is now valid (tests/208), so the runs no longer show it. A decode error now warns and is skipped, as an unreadable file is, so renderer setup continues. No build with that change has run.",
		owner: "_docs/16-rebuild.md",
		shown_by: [
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/src/renderer/generic.zig`,
				line: 2119,
				text: "error decoding background image file",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/renderer/generic.zig",
				line: 836,
				text: "try result.prepBackgroundImage();",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/apprt/embedded.zig",
				line: 1847,
				text: 'log.err("error initializing surface err={}", .{err});',
			},
			{
				kind: "command",
				command:
					"log show --style ndjson --predicate 'subsystem == \"com.yenchat.yen\"' in a guest run of 1.313 with background-image set to a PNG whose IDAT CRC is wrong",
				output:
					"Error default wuffs_png: decode err=png: bad checksum\nFault default embedded_window: error initializing surface err=error.WuffsError",
			},
		],
		subject: "app",
		touches: ["YNB-config.background-image", "UPS-app-support.backgrounds"],
	},
	{
		action: "fix",
		defect:
			"On a Mac without the Command Line Tools, the first prompt of a pane opens the system dialog that offers to install them: the zsh and bash integration run `yen ide detect --cached --format env`, and in a folder with no project marker (such as the home folder) find_project_root runs `python3`, the /usr/bin shim that asks for the tools.",
		evidence: "executed",
		id: "BDF-app.first-prompt-developer-tools-dialog",
		...retiredBy("ide-removal"),
		links: [],
		notes:
			"Guest probes without the app: the bundled CLI's detect opened the dialog in 1.6 s, the python3 shim alone in 0.2 s, and /usr/bin/true never. A 1.313 run with shell-integration = none showed no dialog, while every run with the integration did. The earlier evaluation's log line naming /usr/bin/strings did not recur. The detect also ran python3 for the local workspace identity in every folder, so it opened the dialog in a folder with package.json too. Fixed on main after 1.313: the detect builds the identity with shell builtins and lists folders for the descendant scan with /usr/bin/find, which is not a shim, and tests/215-ide-detect-no-developer-tools.test.ts fails when the detect, the opt-in history and env hooks or the zsh and bash first prompt start a /usr/bin developer-tool shim. In the guest the committed CLI, unpacked beside the installed 1.313, finished the detect with a workspace identity and opened no dialog in the home folder or in a folder with a marker, while the installed CLI opened it in both. The fix ships with the next release; the candidate must not open the dialog either.",
		owner: "_docs/16-rebuild.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh",
				line: 245,
				text: "_yen_run_app_command ide detect --cached --format env",
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/common.sh",
				line: 539,
				text: 'descendant=$(find_unique_descendant_project_root "${path}" || true)',
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/common.sh",
				line: 428,
				text: "python3 - \"${start_dir}\" <<'PY'",
			},
			{
				kind: "field",
				path: "rebuild/guest/probes/probe-ide-detect.json",
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: "rebuild/guest/probes/probe-python3.json",
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: "rebuild/guest/probes/probe-control.json",
				keys: ["installer_seen"],
				equals: false,
			},
			{
				kind: "field",
				path: "rebuild/guest/runs/hunt-fresh-on-nosi.json",
				keys: ["collected", "developer_tools", "installer_seen_seconds"],
				equals: null,
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/workspace-identity.sh",
				line: 84,
				text: "python3 - \"${root}\" <<'PY'",
			},
			{
				kind: "field",
				path: `${PROBES}/fix-ide-detect-project.json`,
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: `${PROBES}/fix-ide-detect-unfixed.json`,
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: `${PROBES}/fix-control.json`,
				keys: ["installer_seen"],
				equals: false,
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/common.sh",
				line: 507,
				text: 'done < <(/usr/bin/find "${root}" -mindepth 1',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/workspace-identity.sh",
				line: 115,
				text: 'printf "local://%s\\n" "$(workspace_identity_quote_path "${root}")"',
			},
			...["fix-ide-detect-fixed", "fix-ide-detect-fixed-proj"].flatMap(
				(id): Proof[] => [
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["installer_seen"],
						equals: false,
					},
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["probe_identity"],
						equals: 1,
					},
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["cli", "files", "lib/ide/common.sh"],
						equals: FIXED_COMMON_SHA256,
					},
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["cli", "files", "lib/ide/workspace-identity.sh"],
						equals: FIXED_IDENTITY_SHA256,
					},
				],
			),
		],
		subject: "app",
		touches: [
			"GST-developer-tools-dialog-source",
			"ECA-ide-auto-context",
			"ECA-ide-detect",
		],
	},
	{
		action: "fix",
		defect:
			"The first prompt's project search goes down from the home folder: in a folder with no project marker, `yen ide detect` walks up to five levels of folders, the home folder's Desktop, Documents and Downloads among them, which macOS lets a program read only after the user agrees.",
		evidence: "source-inspected",
		id: "BDF-app.first-prompt-folder-access",
		...retiredBy("ide-removal"),
		links: ["BDF-app.first-prompt-developer-tools-dialog"],
		notes:
			"For the CLI that 1.313 bundles the evidence is source only: its Python os.walk covers the same folders, and it was not run on a Mac that has the Command Line Tools. The question itself was seen in the guest with 1.313 and this repository's CLI before the fix, which lists the folders with /usr/bin/find. The fix starts the search at neither the home folder nor a folder above it, and, with no run that showed a question there, at neither ~/Library, /Volumes nor the /System folders that lead to the homes (ide_detect_skips_folder), and tests/215-ide-detect-no-developer-tools.test.ts fails when the search starts there.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/common.sh",
				line: 539,
				text: 'descendant=$(find_unique_descendant_project_root "${path}" || true)',
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/common.sh",
				line: 491,
				text: "for current_root, dirnames, filenames in os.walk(str(root)):",
			},
			{
				kind: "command",
				command:
					"a fresh guest, 35 s after the launch of 1.313 with this repository's CLI before the fix: the processes named find, the TCC prompts in the unified log, the dialog processes, and find again after the app ended",
				output:
					"find_running=1 prompt subject=com.yenchat.yen service=kTCCServiceSystemPolicyDesktopFolder dialog=1 find_after=1",
			},
			{
				kind: "command",
				command: "the same run with the fixed CLI",
				output: "find_running=0 no prompt dialog=0 find_after=0",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/common.sh",
				line: 468,
				text: 'ide_detect_skips_folder "${root}" && return 1',
			},
		],
		subject: "app",
		touches: ["ECA-ide-auto-context", "ECA-ide-detect"],
	},
	{
		action: "fix",
		defect:
			"The zsh and bash exit hooks do not end a detect that still runs. The shell starts the detect in a background subshell and records that subshell's process ID; the hook signals only that process, and the CLI that it started lives on after the shell. The candidate has the same defect.",
		evidence: "executed",
		id: "BDF-app.detect-left-at-exit",
		...retiredBy("ide-removal"),
		links: [
			"BDF-app.detect-file-left-at-hang-up",
			"BDF-app.first-prompt-folder-access",
		],
		notes:
			"Shown with a stand-in for the CLI that sleeps, in an interactive zsh and bash with the integration loaded. A detect ends by itself, so the defect shows only when one hangs or is slow: in the guest runs of BDF-app.first-prompt-folder-access the search still ran after 1.313 had ended. A change of folder stops an older detect with the same signal. Fixed in the source after the candidate of the guest runs: perl makes the detect lead a process group of its own and then becomes the CLI, and the exit hooks and a newer detect signal that group, so the CLI and the programs it starts end. A hook signals only a child of its own shell, so a process that got the PID of an ended detect gets no signal. tests/259-shell-integration-contracts.test.ts checks the exit and the change of folder in zsh and bash, and that the user's traps, exit hooks and exit status stay; tests/267-detect-ends-with-shell.test.ts checks, on a terminal, the exit, a hang-up, a newer detect, a reused PID, and that the user's jobs and job control stay and nothing is printed. No app with the fix has run.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: ZSH_INTEGRATION,
				line: 245,
				text: "( _yen_run_app_command ide detect --cached --format env",
			},
			{
				kind: "line",
				root: "checkout",
				path: ZSH_INTEGRATION,
				line: 291,
				text: "/usr/bin/perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' --",
			},
			{
				kind: "line",
				root: "checkout",
				path: BASH_INTEGRATION,
				line: 430,
				text: "{ /usr/bin/perl -e 'setpgrp(0, 0); exec @ARGV or exit 127' --",
			},
			{
				kind: "command",
				command:
					"an interactive zsh, then bash, that starts a detect whose CLI sleeps 30 s and exits: the CLI's process after the shell has ended",
				output: "zsh=alive bash=alive",
			},
			{
				kind: "command",
				command:
					"bun test tests/267-detect-ends-with-shell.test.ts tests/259-shell-integration-contracts.test.ts -t detect, five runs with the fix",
				output: "105 pass 0 fail",
			},
		],
		subject: "app",
		touches: ["ECA-ide-auto-context", "ECA-ide-cleanup-on-exit"],
	},
	{
		action: "fix",
		defect:
			"`yen ide lint run --changed` fails when none of the changed files is one that the linter reads. The plan drops a step that has no file before it counts the files, so `no-matching-changed-files`, which succeeds, is never reached, and the run is blocked with `scope-unavailable`. `fmt` and `fix` use the same plan. The candidate has the same defect.",
		evidence: "executed",
		id: "BDF-app.changed-files-no-match",
		...retiredBy("ide-removal"),
		links: [],
		notes:
			"Fixed in the source after the candidate of the guest runs: the plan keeps a step that it recognizes when the step has no file, and leaves that step out of the commands. tests/265-ide-project-contracts.test.ts checks it. No app with the fix has run.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/quality.sh",
				line: 441,
				text: "if not files:",
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/quality.sh",
				line: 686,
				text: 'preview["planStatus"] = "no-matching-changed-files"',
			},
			{
				kind: "command",
				command:
					"yen ide lint run --changed --format json in a project whose lint script is `eslint .` and whose only change is a text file",
				output: "planStatus=scope-unavailable exit=1",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/quality.sh",
				line: 677,
				text: 'if not step.get("eligibleFiles"):',
			},
			{
				kind: "command",
				command: "the same with the fix",
				output: "planStatus=no-matching-changed-files exit=0",
			},
		],
		subject: "app",
		touches: ["EIF-quality-run.untested"],
	},
	{
		action: "fix",
		defect:
			"Without python3, `yen ide test status` ends with `python3: command not found` and `yen ide verify` with `Invalid watch interval '1'`. Both use python3 for their own work before they look at the project, so neither prints `missing-python`. The candidate has the same defect.",
		evidence: "executed",
		id: "BDF-app.ide-needs-python3",
		...retiredBy("ide-removal"),
		links: [],
		notes:
			"Shown on a PATH without python3 and python. A Mac without the developer tools has a python3 that only offers to install them, and that case was not run. verify also lost the reason in its row: the pytest row had an empty command field, and the tab IFS that reads the row drops an empty field. Fixed in the source after the candidate of the guest runs: test status says that it needs python3 and names missing-python, the watch interval check uses the shell, and the pytest row keeps its command, so verify records the pytest step as skipped because python is missing. The other `yen ide` commands still use python3 for their own work. tests/265-ide-project-contracts.test.ts checks both commands and the interval. No app with the fix has run.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/verify-test.sh",
				line: 123,
				text: 'local py_reason="missing-python"',
			},
			{
				kind: "command",
				command:
					"yen ide test status, then yen ide verify --no-build --no-security, in a Python project on a PATH without python3 and python",
				output:
					"test=127 python3: command not found verify=1 Invalid watch interval '1'",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/verify-test.sh",
				line: 1085,
				text: 'yen_error "python3 is required to show the test status (missing-python)."',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/verify-test.sh",
				line: 122,
				text: 'local py_cmd="python3 -m pytest -q"',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/common.sh",
				line: 132,
				text: '[[ ! "${interval}" =~ [1-9] ]]',
			},
			{
				kind: "command",
				command:
					"the same with the fix, and the pytest row of the verify summary",
				output:
					"test=1 python3 is required to show the test status (missing-python) verify=0 pytest 127 python missing",
			},
		],
		subject: "app",
		touches: ["EIF-verify-test.untested"],
	},
	{
		action: "fix",
		defect:
			"While `yen ide debug start` runs a debugger in the foreground, `yen ide debug status` in a second shell calls it stale. The start records an empty process ID, and the status needs one to call the debugger running. The candidate has the same defect.",
		evidence: "executed",
		id: "BDF-app.debug-start-reads-stale",
		...retiredBy("ide-removal"),
		links: [],
		notes:
			"A managed session records its process and is not affected. Fixed in the source after the candidate of the guest runs: the debugger replaces the subshell that writes the launching state with the subshell's process ID, so debug status reads it as running, and debug stop ends the debugger and not the CLI, which then records the end. tests/265-ide-project-contracts.test.ts checks both. No app with the fix has run.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/debugger.sh",
				line: 912,
				text: '"status=launching" \\',
			},
			{
				kind: "line",
				root: "app",
				path: "yen-cli/lib/ide/debug-targets.sh",
				line: 93,
				text: "running|launching)",
			},
			{
				kind: "command",
				command:
					"yen ide debug status --format json, called by a stand-in for pdb that `yen ide debug start a.py:1` runs",
				output: "state=stale",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/ide/debugger.sh",
				line: 928,
				text: '"pid=$(exec /bin/sh -c \'echo "$PPID"\')"',
			},
			{
				kind: "command",
				command: "the same with the fix",
				output: "state=running",
			},
		],
		subject: "app",
		touches: ["EIF-debug-targets.untested"],
	},
	{
		action: "fix",
		defect:
			"The first prompt's detect file can stay after its pane when the terminal closes while the shell waits at its prompt. A second hang-up comes when login, the session leader, ends. In zsh it can interrupt the exit hook or make zsh skip it. In bash it ends the shell before the hook starts, at almost every close: bash-preexec takes the first command of the EXIT trap for a typed one and runs the preexec functions first. A user's own EXIT trap in bash is lost the same way. The candidate has the same defect.",
		evidence: "executed",
		id: "BDF-app.detect-file-left-at-hang-up",
		...retiredBy("ide-removal"),
		links: ["BDF-app.first-prompt-folder-access"],
		notes:
			"Measured without YEN: each app's zsh integration, zsh idle at its prompt, the master side closed, and a stand-in for login as the session leader. That is the one case that lost a file at this rate: a SIGHUP alone, or zsh as the session leader, lost none, and the output load of the guest lost 2 (1.313) and 1 (candidate) of 400. The candidate lost more in each of the four sets (25 and 37 of 400, 10 and 16 of 400, 25 and 38 of 1,200, 13 and 24 of 1,200), and the reason is not found; the new file name is not the reason. In the guest runs of scripts/rebuild/98-guest-cli.ts it was the other way: the file stayed after 14 of 46 launches of 1.313 and 7 of 46 of the candidate. In the traced runs the hook had started and not finished in 80 of the 99 losses, and in 19 it had finished and the file stayed. With the hang-up ignored from the start of the hook, every loss came before the hook started. The file has mode 0600 in the user's own temporary folder. A later interleaved set did not repeat the difference (1.313 70 and the candidate 60 of 1,600), and with a leader that outlives the hang-up both remove the file in the same time (600 ends for each app, median 2.5 ms, difference -0.06 to 0.05 ms at 95%). Fixed in the source after the candidate of the guest runs, which keeps the defect as a known limit (detect-file-left in scripts/rebuild/lib/guest-privacy-check.ts): both shells remove the file in a subshell that ignores the hang-up, zsh looks again in a second hook, and bash keeps bash-preexec out of its EXIT trap. tests/254-detect-file-hang-up.test.ts sends the hang-up at fixed points and checks the user's traps, hooks and exit status. What remains is in bash, when the hang-up comes before the hook ignores it; a user's own EXIT trap runs before the hook and makes that more frequent. With the detect fix of BDF-app.detect-left-at-exit as well, bash still left the file in 42 of 800 interleaved ends, against 37 of 800 without it, so about 5% of bash closes remain and no small change removes them. The end-to-end case in tests/259-shell-integration-contracts.test.ts once let its stand-in end at the first hang-up, so that end raced the hook: with no detect file pending, bash left all 1,000 files in 19 of 20 ends and zsh in none, on one host at load about 2. The stand-in now outlives the first hang-up, and the test sends the second one after the hook has removed the first file, to the shell and to the job that removes the files; it fails when bash, or zsh in both of its hooks, stops ignoring the hang-up. No app with the fix has run.",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: ZSH_INTEGRATION,
				line: 197,
				text: 'command rm -f -- "${_YEN_IDE_DETECT_PREFIX}"-*.env',
			},
			{
				kind: "line",
				root: "app",
				path: ZSH_INTEGRATION,
				line: 307,
				text: "zshexit_functions+=(_yen_ide_cleanup)",
			},
			{
				kind: "line",
				root: "app",
				path: BASH_INTEGRATION,
				line: 453,
				text: "builtin trap '__yen_ide_cleanup' EXIT",
			},
			{
				kind: "command",
				command:
					"3,200 ends of an idle zsh for each app, with a stand-in for login as the session leader: the detect files that stayed",
				output: "release=73/3200 candidate=115/3200",
			},
			{
				kind: "command",
				command:
					"the same with a trace in the exit hook, 600 ends for each app: the files that stayed, and those whose hook started and did not finish",
				output: "release=49/600 candidate=50/600 started_not_finished=80/99",
			},
			{
				kind: "command",
				command:
					"the same with SIGHUP ignored from the start of the exit hook, 600 ends for each app",
				output: "release=10/600 candidate=10/600",
			},
			{
				kind: "command",
				command:
					"1,600 interleaved ends of an idle zsh and of an idle bash for each version, with the same stand-in: the detect files that stayed",
				output:
					"zsh release=70/1600 candidate=60/1600 fixed=0/1600; bash release=1575/1600 candidate=1578/1600 fixed=74/1600",
			},
			{
				kind: "command",
				command:
					"800 interleaved ends of an idle bash for the hang-up fix alone and for the tree that also has the detect fix, with the same stand-in",
				output: "bash hang-up-fix=37/800 both=42/800",
			},
			{
				kind: "command",
				command:
					"20 ends of an idle bash and of an idle zsh with the fix, 1,000 files of the detect prefix and no detect file pending, with a stand-in for login that ends at the first hang-up and with one that outlives it: the ends that left files",
				output:
					"ends-at-first bash=19/20 zsh=0/20; outlives bash=0/20 zsh=0/20",
			},
		],
		subject: "app",
		touches: ["ECA-ide-auto-context", "ECA-ide-detect"],
	},
	{
		action: "fix",
		defect:
			"On a Mac without the Command Line Tools, the docked tab sidebar opens the system dialog that offers to install them: for each tab's working folder it runs a git status through GitDrawerShellClient, which starts /usr/bin/git, the shim that asks for the tools, every 15 seconds and without the user asking. The client's only guard, FileManager.isExecutableFile, is true for the shim. Worktree naming in the split labels runs the same client.",
		evidence: "executed",
		id: "BDF-app.sidebar-git-developer-tools-dialog",
		links: ["BDF-app.first-prompt-developer-tools-dialog"],
		notes:
			"Guest probes of 1.313 with one pane, the first-prompt detect run by the committed CLI and a 90 s watch: with the default transient sidebar no dialog and no install request, in the home folder or in a folder with a .git directory; with the docked sidebar the dialog within about 6 s in either folder, and the unified log names six libxcselect install requests from git whose parent is the app. The git shim alone opened the dialog in 0.1 s and /usr/bin/true never; the fix's file tests alone answered no git (exit 1) and opened none. Fixed on main after 1.313: GitDrawerShellClient.run first asks DeveloperToolAvailability.gitIsInstalled, which tests files only (the target of /var/db/xcode_select_link, else the Command Line Tools, else Xcode) on every call, and tests/221-app-developer-tool-shims.test.ts fails when an automatic /usr/bin shim start skips it. The fixed app ran in the guest as the tracked host build of main (ReleaseLocal, ad hoc signed, its executable holding the three developer-tools paths): with one pane in the home folder, in a folder with a .git directory, and there with the docked sidebar, it lived through each 90 s watch with a pane shell and a window, opened no dialog and logged no install request, while in the same sitting /usr/bin/true opened none, the git shim alone opened it, and 1.313 with the docked sidebar opened it again within about 7 s with six install requests from git whose parent is the app. The fix ships with the next release, and the candidate must not open the dialog either.",
		owner: "_docs/16-rebuild.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/GitDrawer/GitDrawerSnapshotService.swift`,
				line: 70,
				text: 'gitExecutableURL = URL(fileURLWithPath: "/usr/bin/git")',
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/GitDrawer/GitDrawerSnapshotService.swift`,
				line: 82,
				text: "guard FileManager.default.isExecutableFile(atPath: Self.gitExecutableURL.path)",
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/TabSidebar/TabSidebarGitContextCache.swift`,
				line: 64,
				text: "refreshInterval: TimeInterval = 15",
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/TabSidebar/TabSidebarController.swift`,
				line: 598,
				text: "gitContextCache.snapshot(forTrustedDirectory: metadata.trustedWorkingDirectory)",
			},
			...["gs-app-home-sidebar", "gs-app-repo-sidebar"].flatMap(
				(id): Proof[] => [
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["installer_seen"],
						equals: true,
					},
					{
						kind: "field",
						path: `${PROBES}/${id}.json`,
						keys: ["install_requests_from_app"],
						equals: 6,
					},
				],
			),
			...["gs-app-home", "gs-app-repo", "gs-control", "gs-git-file-test"].map(
				(id): Proof => ({
					kind: "field",
					path: `${PROBES}/${id}.json`,
					keys: ["installer_seen"],
					equals: false,
				}),
			),
			{
				kind: "field",
				path: `${PROBES}/gs-git-file-test.json`,
				keys: ["probe_exit"],
				equals: 1,
			},
			{
				kind: "field",
				path: `${PROBES}/gs-git.json`,
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/GitDrawer/GitDrawerSnapshotService.swift`,
				line: 77,
				text: "guard developerToolsInstalled(),",
			},
			...["sg-built-home", "sg-built-repo", "sg-built-repo-sidebar"].flatMap(
				(id): Proof[] =>
					(
						[
							[["installer_seen"], false],
							[["install_requests_from_app"], 0],
							[["app", "source"], "built"],
							[["app", "alive_at_end"], "yes"],
							[["app", "pane_shell"], "yes"],
							[["built", "fix_literals"], 3],
						] as [string[], unknown][]
					).map(
						([keys, equals]): Proof => ({
							kind: "field",
							path: `${PROBES}/${id}.json`,
							keys,
							equals,
						}),
					),
			),
			{
				kind: "field",
				path: `${PROBES}/sg-release-repo-sidebar.json`,
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: `${PROBES}/sg-git.json`,
				keys: ["installer_seen"],
				equals: true,
			},
			{
				kind: "field",
				path: `${PROBES}/sg-control.json`,
				keys: ["installer_seen"],
				equals: false,
			},
		],
		subject: "app",
		touches: [
			"GST-developer-tools-dialog-source",
			"EWS-tab-sidebar-metadata",
			"EWS-tab-sidebar-modes",
			"EWS-worktree-naming",
			"EPR-defaults.com.yenchat.yen.tabSidebarPresentationMode",
		],
	},
	{
		action: "fix",
		defect:
			"Undo does not bring a closed window back as a window: while another terminal window is open, it comes back as a tab of that window, and a custom tab name is gone. The shells are the same ones.",
		evidence: "executed",
		id: "BDF-app.undone-window-joins-tabs",
		links: [],
		notes:
			"Seen in two guest clones, where the app is never active. A command-line program with the tabbing preference in full screen joins a second window to the first when the second is ordered front while its tabbing mode is .preferred, and leaves it a window when the mode is .automatic. Undo showed the window on the turn the mode was still .preferred. The source now shows it on the next turn, and UndoState keeps the typed tab title. In one guest script run of each app with that source built, the candidate brought the undone window back as a window of its own with its custom tab name, as opened, and its saved layout held two windows; 1.313 joined it to another window as a tab without the name, and its saved layout held one window of three tabs (rebuild/guest/automation, cause undone-window-joins-tabs).",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "command",
				command:
					"bun scripts/rebuild/13-guest-automation.ts --run au-script-release",
				output:
					"opened: -(me quit late pane) -(tab) + au-tab(window); after the closed window was undone: -(me quit late pane) -(tab) -(window)",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/macos/Sources/Features/Terminal/TerminalController.swift`,
				line: 1049,
				text: "let titleOverride: String?",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/macos/Sources/Features/Terminal/TerminalController.swift`,
				line: 1061,
				text: "scheduleInitialPresentation {",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/Window Styles/TerminalWindow.swift",
				line: 101,
				text: "tabbingMode = .preferred",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/TerminalController.swift",
				line: 287,
				text: "AppKit will tab this window",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/TerminalController.swift",
				line: 1042,
				text: "struct UndoState",
			},
		],
		subject: "app",
		touches: ["ESS-undo-close-keeps-session"],
	},
	{
		action: "fix",
		defect:
			"After a window or tab closes within undo-timeout of its opening, undo claims to work for good: with nothing to undo it answers true and does nothing, the Undo menu item stays enabled, and the undo keys are taken from the program in the pane, which the engine promises to leave them to.",
		evidence: "executed",
		id: "BDF-app.undo-answers-with-none-due",
		links: ["BDF-app.undone-window-joins-tabs"],
		notes:
			"The close registers its undo and calls window.close() in one event, and windowWillClose then removed the window's own New Window or New Tab undo while the event's undo group was open. A command-line program with UndoManager and no window shows it: removal inside the group leaves canUndo true, and removal after the group leaves it false. In the guest each later undo with none due answered true. The source now removes the actions on the next turn. In one guest script run of each app with that source built, the candidate's late, repeated and idle undo answered false, and its undo of a pane, a tab and a window answered true and brought the same shell back; 1.313's late, repeated and idle undo answered true (rebuild/guest/automation, cause undo-answers-with-none-due).",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "command",
				command:
					"bun scripts/rebuild/13-guest-automation.ts --run au-script-release",
				output:
					"undo_idle=true, undo_late=true, undo_again=true, with the same windows, tabs and panes before and after",
			},
			{
				kind: "command",
				command:
					"swiftc with ExpiringUndoManager.swift and a program that registers New Window, then Close Window with removeAllActions(withTarget:) in one event",
				output:
					"canUndo=true, late undos that answer true=40 of at most 40, ran=0; with the removal one event later: canUndo=false, 0",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/macos/Sources/Features/Terminal/BaseTerminalController.swift`,
				line: 1270,
				text: "closingUndo?.removeAllActions(withTarget: self)",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/TerminalController.swift",
				line: 903,
				text: 'undoManager.setActionName("Close Window")',
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/TerminalController.swift",
				line: 736,
				text: 'undoManager.setActionName("Close Tab")',
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/YEN/Ghostty.App.swift",
				line: 902,
				text: "guard let undoManager, undoManager.canUndo else { return false }",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/Surface.zig",
				line: 3209,
				text: "if (leaf.flags.performable and !performed) {",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/input/Binding.zig",
				line: 925,
				text: "for terminal applications to use.",
			},
		],
		subject: "app",
		touches: ["ESS-undo-close-keeps-session"],
	},
	{
		action: "fix",
		defect:
			"With macos-applescript = false the app ignores the request to quit that another program sends through macOS: it stays open, with no question and no message.",
		evidence: "executed",
		id: "BDF-app.quit-request-without-applescript",
		links: [],
		notes:
			"NSRunningApplication.terminate sends the quit Apple event. The dictionary gives that event to handleQuitScriptCommand, which returned before terminate when AppleScript was off. In two guest clones the app still ran 30 s after the request, and the two launches before it, with AppleScript on, quit at once. The Dock's Quit, log out and restart use the same event. The menu's Quit does not go through the handler. The source now terminates for the event. In one guest script run of each app with that source built, the candidate quit on the request with AppleScript off, and 1.313 still ran 30 s after it and was ended by SIGKILL (rebuild/guest/automation, cause quit-request-without-applescript).",
		owner: "_docs/12-commands.md",
		shown_by: [
			{
				kind: "command",
				command:
					"bun scripts/rebuild/13-guest-automation.ts --run au-script-release",
				output:
					"au-end-2 and au-end-3: ended_by=quit; au-end-4, with macos-applescript = false: ended_by=quit-timeout",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${TREE}/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift`,
				line: 238,
				text: "func handleQuitScriptCommand(_: NSScriptCommand)",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/YEN.sdef",
				line: 28,
				text: '<responds-to command="quit">',
			},
		],
		subject: "app",
		touches: [],
	},
	{
		action: "fix",
		defect:
			"After a pane closes and can no longer be undone, the app can keep that pane's terminal open, with nothing on its other end, until it opens more panes. 1.313 shows it, and so did the candidates of 1c0a1a46 (three of three shell runs) and 23c6734b (two of three), both before 1aeb122c; no committed shell record of the candidate of 89092a06 holds one. A missed quit after the cycles comes with zmx's unbounded output queues while App Nap slows the app (the unbounded-zmx-queue cause of 13-guest-automation.ts). A missed quit also happens with no held terminal: diagnostic run c13-m2 of the candidate ead963b4 missed its quit with none. In separate diagnostic runs, the candidate of b195df3a quit within 2.39 s in four of four quits that held the terminal at background priority while output advanced. The runs do not vary the hold alone, so the effect of the held terminal alone on quit time is not measured yet.",
		evidence: "executed",
		id: "BDF-app.kept-latest-pane",
		links: [],
		notes:
			"Seen in guest shell runs of both apps and both builds, in the count before the cycles: the kept terminal is the one of the pane the remote case ended last, held by the app process alone, and the count after ten cycles keeps nothing. The rule proof states the claim over the committed shell records (lib/kept-latest-pane.ts): some run held a closed terminal at the first look before the cycles, each settled count kept that pane or nothing, and each run that kept it keeps nothing after ten cycles. The first look counts every terminal the app holds, not only those with no child of the app on them, because a closed pane's terminal can still have a child at that look. An earlier statement of this row said the quit after the cycles timed out exactly when the app held such a terminal; diagnostic run c13-m2 missed its quit with no held terminal, so a held terminal is not needed for it, and the missed quits came with an unbounded zmx backlog and App Nap (cause unbounded-zmx-queue in lib/guest-auto-check.ts). The two 1.313 runs that timed out held a terminal at the first look. Only one still held it at the settled count. Neither count measures the hold at the quit request. The separate re-arm diagnostics check all three conditions at the request and do not establish causation. Whether the next pane opens late is not established: one launch that kept the pane opened its first cycle pane sooner than a launch that kept nothing. The engine closes a pane's terminal only when it frees the pane's process, so something in the app still holds the closed surface. The memory graphs of the au-holders runs, which stay in scratch, show in every kept count of both apps the closed pane's view still as its window's first responder, and after one more pane also as TerminalController.focusedSurface, a strong property; which reference keeps it alive they do not show.",
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{ kind: "rule", rule: "kept-latest-pane" },
			{
				kind: "command",
				command:
					"bun scripts/rebuild/13-guest-automation.ts --run au-holders-candidate --tar <signed copy>",
				output:
					"before-1, before-2, after-1, after-2, next-1, next-2: kept, panes 5, surfaces 6, kept terminals 1 and 1; middle-1: let go; owners in both graphs: TitlebarTabsTahoeTerminalWindow._firstResponder, and in next-1 and next-2 TerminalController.focusedSurface",
			},
			{
				kind: "line",
				root: "mirror",
				path: "src/termio/Exec.zig",
				line: 939,
				text: "if (self.pty) |*pty| pty.deinit();",
			},
			{
				kind: "line",
				root: "mirror",
				path: "macos/Sources/Features/Terminal/BaseTerminalController.swift",
				line: 44,
				text: "var focusedSurface: YEN.SurfaceView? {",
			},
		],
		subject: "app",
		touches: ["ESC-function.ghostty-surface-free", "ESS-close-ends-session"],
	},
	{
		action: "fix",
		defect:
			"A split asked from the CLI opens in the key window, not in the window of the pane the command came from: the yen web receiver passes no source window, so BrowserCommandService uses NSApp.keyWindow, then NSApp.mainWindow. In a fresh launch, and after the browser utility window closes, no terminal window is key, so the split is refused; with two terminal windows it can open in the other one.",
		evidence: "source-inspected",
		id: "BDF-app.cli-split-uses-key-window",
		links: [],
		notes:
			"The capture runs P1, D1 and run 4 saw the refusal on the candidate, and D3 saw a split refused after `close --automatic` and opened after the dictionary's activate and focus, with the window list unchanged; the three files are byte-identical in 1.313. The candidate's CLI sends its pane's YEN_SURFACE_ID as surface_id, the key yen pane uses, and the receiver opens the split in the window of the controller whose split tree holds that pane, so a pane hidden behind a zoomed split counts; a pane it cannot find, or a surface_id that is not a UUID, names no window, and the split falls back to the key window as before.",
		owner: "_docs/15-browser.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/WebPreview/BrowserCommandService.swift`,
				line: 93,
				text: "let splitWindow = sourceWindow ?? keyWindowProvider() ?? NSApp.mainWindow",
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/WebPreview/WebPreviewCommands.swift`,
				line: 155,
				text: "BrowserCommandService.shared.perform(",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/commands/core/web",
				line: 130,
				text: "userInfo.surface_id = surfaceId;",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/WebPreview/WebPreviewCommands.swift`,
				line: 141,
				text: "WebPreviewCommandReceiver.windowOwningSurface(surfaceID, in: NSApp.windows)",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/WebPreview/WebPreviewCommands.swift`,
				line: 226,
				text: "return controller.surfaceTree.contains { $0.id == surfaceID }",
			},
			{
				kind: "line",
				root: "checkout",
				path: `${OVERLAY}/Features/WebPreview/WebPreviewCommands.swift`,
				line: 184,
				text: "sourceWindow: sourceWindow,",
			},
		],
		subject: "app",
		touches: ["ECA-web-open-split"],
	},
	{
		action: "fix",
		defect:
			"yen web names its target only for an install named YEN.app and a development checkout, so from a verify copy, a renamed or a duplicated install it posts with no target, and the app acts on a command with no target, so every running YEN receives it. Its running check also knows only the YEN.app and YENVerify.app paths, so a renamed copy alone counts as not running.",
		evidence: "executed",
		id: "BDF-app.cli-web-untargeted-from-renamed-copy",
		links: [],
		notes:
			"The candidate's CLI reads CFBundleExecutable from its own bundle's Info.plist and targets that executable, with no list of names; the development checkout keeps its zig-out target, and YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH with YEN_WEB_TARGET_EXECUTABLE_PATH still overrides it. Inside a bundle that cannot name its executable it sends nothing and exits 1. With a target, only that executable counts as running, compared by physical path on both sides, and the app compares a posted target with its own executable after resolving symbolic links.",
		owner: "_docs/15-browser.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: "yen-cli/commands/core/web",
				line: 80,
				text: "*/YEN.app/Contents/Resources)",
			},
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/WebPreview/WebPreviewCommands.swift`,
				line: 199,
				text: "return true",
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/lib/common.sh",
				line: 153,
				text: '[[ "${found}" == "${want}" ]] || continue',
			},
			{
				kind: "line",
				root: "checkout",
				path: "yen-cli/commands/core/web",
				line: 71,
				text: "this app bundle cannot name its own executable",
			},
			{
				kind: "resolver",
				root: "app",
				bundle: "YEN.app",
				executable: "yen",
				target: "own",
			},
			{
				kind: "resolver",
				root: "app",
				bundle: "YENVerify.app",
				executable: "yenverify",
				target: "none",
			},
			{
				kind: "resolver",
				root: "app",
				bundle: "YEN 2.app",
				executable: "yen",
				target: "none",
			},
			{
				kind: "resolver",
				root: "app",
				bundle: "YEN Beta.app",
				executable: "yen",
				target: "none",
			},
			{
				kind: "resolver",
				root: "checkout",
				bundle: "YEN.app",
				executable: "yen",
				target: "own",
			},
			{
				kind: "resolver",
				root: "checkout",
				bundle: "YENVerify.app",
				executable: "yenverify",
				target: "own",
			},
			{
				kind: "resolver",
				root: "checkout",
				bundle: "YEN 2.app",
				executable: "yen",
				target: "own",
			},
			{
				kind: "resolver",
				root: "checkout",
				bundle: "YEN Beta.app",
				executable: "yen",
				target: "own",
			},
		],
		subject: "app",
		touches: ["ECA-web-open", "ECA-web-status"],
	},
];

export interface ProofContext {
	/** The checkout: `checkout` citations, sets and committed records. */
	root: string;
	/** The reference replay's repository root: `mirror` citations. */
	replay: string;
	commit: string;
	/** Each reference generated-tree file's `source-files` digest. */
	sources: Map<string, string>;
}

function lineText(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	if (proof.root === "app") return gitShow(ctx.commit, proof.path);
	const path = join(ctx.root, proof.path);
	return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** A reference generated-tree file's text from the replay, or null when it is not the inventory's bytes. */
function mirrorText(ctx: ProofContext, path: string): string | null {
	const digest = ctx.sources.get(path);
	const bytes = digest ? replayBytes(ctx.replay, path, digest) : null;
	return bytes ? bytes.toString("utf8") : null;
}

function notReplayed(path: string): string {
	return `mirror file ${path} is missing from the reference replay or differs from the source inventory`;
}

function checkLine(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	if (proof.root === "mirror") {
		const text = mirrorText(ctx, proof.path);
		if (text === null) return notReplayed(proof.path);
		return lineHolds(text, proof);
	}
	const text = lineText(ctx, proof);
	if (text === null)
		return `${proof.root} file ${proof.path} is missing or differs from the reference`;
	return lineHolds(text, proof);
}

function lineHolds(
	text: string,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	const line = text.split("\n")[proof.line - 1] ?? "";
	return line.includes(proof.text)
		? null
		: `${proof.path}:${proof.line} does not hold ${JSON.stringify(proof.text)}`;
}

/** The checkout's Swift files under a folder, as repository paths. */
function checkoutSwift(root: string, dir: string): string[] {
	const full = join(root, dir);
	if (!existsSync(full)) return [];
	return readdirSync(full, { recursive: true, encoding: "utf8" })
		.filter((name) => name.endsWith(".swift"))
		.map((name) => `${dir}/${name}`);
}

function checkSearch(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "search" }>,
): string | null {
	const found: string[] = [];
	const paths =
		proof.root === "checkout"
			? checkoutSwift(ctx.root, proof.dir)
			: [...ctx.sources.keys()].filter(
					(path) => path.startsWith(`${proof.dir}/`) && path.endsWith(".swift"),
				);
	if (proof.root === "checkout" && paths.length === 0)
		return `checkout folder ${proof.dir} holds no Swift file`;
	for (const path of paths.sort()) {
		const text =
			proof.root === "checkout"
				? readFileSync(join(ctx.root, path), "utf8")
				: mirrorText(ctx, path);
		if (text === null) return notReplayed(path);
		text.split("\n").forEach((line, index) => {
			if (line.includes(proof.text)) found.push(`${path}:${index + 1}`);
		});
	}
	const want = [...proof.matches].sort().join(", ");
	return found.join(", ") === want
		? null
		: `search for ${proof.text} found [${found.join(", ")}], not [${want}]`;
}

/** The inventory rule syntax, plus number fields compared by equality. */
function rowMatches(
	set: string,
	where: Record<string, unknown>,
	row: Row,
): boolean {
	const numbers = Object.entries(where).filter(
		([, value]) => typeof value === "number",
	);
	const rest = Object.fromEntries(
		Object.entries(where).filter(([, value]) => typeof value !== "number"),
	);
	if (numbers.some(([field, value]) => row[field] !== value)) return false;
	return ruleMatches({ set, where: rest as never }, set, row);
}

function checkRows(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "rows" }>,
): string | null {
	const count = setRows(ctx.root, proof.set).filter((row) =>
		rowMatches(proof.set, proof.where, row),
	).length;
	return count === proof.count
		? null
		: `${proof.set} has ${count} matching rows, not ${proof.count}`;
}

function checkField(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "field" }>,
): string | null {
	const full = join(ctx.root, proof.path);
	if (!existsSync(full)) return `${proof.path} is missing`;
	let value: unknown = JSON.parse(readFileSync(full, "utf8"));
	for (const key of proof.keys)
		value = (value as Record<string | number, unknown> | undefined)?.[key];
	return JSON.stringify(value) === JSON.stringify(proof.equals)
		? null
		: `${proof.path} ${proof.keys.join(".")} is ${JSON.stringify(value)}, not ${JSON.stringify(proof.equals)}`;
}

const WEB_CLI = "yen-cli/commands/core/web";

/** A bundle folder named `bundle` whose Info.plist declares `executable`, in a new temporary folder. */
function fixtureBundle(bundle: string, executable: string): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-72-bundle-")));
	const contents = join(dir, bundle, "Contents");
	mkdirSync(join(contents, "Resources"), { recursive: true });
	mkdirSync(join(contents, "MacOS"), { recursive: true });
	writeFileSync(
		join(contents, "Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>${executable}</string>\n</dict>\n</plist>\n`,
	);
	writeFileSync(join(contents, "MacOS", executable), "#!/bin/sh\n");
	chmodSync(join(contents, "MacOS", executable), 0o755);
	return dir;
}

function checkResolver(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "resolver" }>,
): string | null {
	// 1.313's CLI is read from the reference replay, never the checkout.
	const path = join(proof.root === "app" ? ctx.replay : ctx.root, WEB_CLI);
	if (!existsSync(path))
		return `the ${proof.root} CLI ${WEB_CLI} is missing from the ${proof.root === "app" ? "reference replay" : "checkout"}`;
	const dir = fixtureBundle(proof.bundle, proof.executable);
	try {
		const own = `${proof.bundle}/Contents/MacOS/${proof.executable}`;
		const got = staticWebTarget(
			readFileSync(path, "utf8"),
			join(dir, proof.bundle, "Contents/Resources"),
			readCliLib(join(proof.root === "app" ? ctx.replay : ctx.root, "yen-cli")),
		);
		const named = got === "" ? "nothing" : got.replace(`${dir}/`, "");
		const want = proof.target === "own" ? own : "nothing";
		return named === want
			? null
			: `the ${proof.root} CLI from ${proof.bundle} targets ${named}, not ${want}`;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** One proof's problem, or null when it holds. */
export function checkProof(ctx: ProofContext, proof: Proof): string | null {
	switch (proof.kind) {
		case "line":
			return checkLine(ctx, proof);
		case "search":
			return checkSearch(ctx, proof);
		case "rows":
			return checkRows(ctx, proof);
		case "field":
			return checkField(ctx, proof);
		case "command":
			return proof.command.trim() && proof.output.trim()
				? null
				: "command proof without a command or its output";
		case "resolver":
			return checkResolver(ctx, proof);
		case "rule":
			return (
				(proof.rule === "icon-record"
					? iconRecordProblems(ctx.root)
					: keptLatestPaneProblems(ctx.root)
				).join("; ") || null
			);
		default:
			return `unknown proof kind ${JSON.stringify((proof as { kind: unknown }).kind)}`;
	}
}

const EXECUTED_KINDS = new Set([
	"rows",
	"field",
	"command",
	"rule",
	"resolver",
]);

function shapeFindings(row: Row, known: Set<string>): Finding[] {
	const where = String(row.id);
	const findings: Finding[] = [];
	const proofs = Array.isArray(row.shown_by) ? (row.shown_by as Proof[]) : [];
	if (proofs.length === 0)
		findings.push({
			where,
			problem:
				"no citation, search, row count, field or command shows the defect",
		});
	if (
		row.evidence === "executed" &&
		!proofs.some((p) => EXECUTED_KINDS.has(p.kind))
	) {
		findings.push({
			where,
			problem: "executed without a run's output among its proofs",
		});
	}
	findings.push(...idFindings(row, "touches", known));
	findings.push(...idFindings(row, "links", known));
	if (typeof row.defect !== "string" || row.defect.trim().length < 20)
		findings.push({ where, problem: "no defect statement" });
	return findings;
}

/** A list of row IDs where every ID names an existing row. */
function idFindings(row: Row, field: string, known: Set<string>): Finding[] {
	const where = String(row.id);
	if (!Array.isArray(row[field])) {
		return [{ where, problem: `${field} is not a list` }];
	}
	return (row[field] as string[])
		.filter((id) => !known.has(id))
		.map((id) => ({ where, problem: `${field} names unknown row ${id}` }));
}

/** Every way a defect row can fail: shape, unknown IDs, and each proof re-checked. */
/**
 * The proofs the generator re-checks: all of a live row's, and on a row a
 * decision retired every proof but those of the checkout, which described
 * files the decision removed.
 */
function checkedProofs(row: Row): Proof[] {
	const proofs = Array.isArray(row.shown_by) ? (row.shown_by as Proof[]) : [];
	if (!isRetiredRow(row)) return proofs;
	return proofs.filter(
		(proof) => !("root" in proof && proof.root === "checkout"),
	);
}

export function defectFindings(
	ctx: ProofContext,
	rows: Row[],
	known: Set<string>,
): Finding[] {
	const findings: Finding[] = [];
	if (rows.length === 0)
		findings.push({ where: "baseline-defects", problem: "no defect rows" });
	for (const row of rows) {
		findings.push(...shapeFindings(row, known));
		for (const proof of checkedProofs(row)) {
			const problem = checkProof(ctx, proof);
			if (problem) findings.push({ where: String(row.id), problem });
		}
	}
	return findings;
}

function countBy(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows)
		out[String(row[field])] = (out[String(row[field])] ?? 0) + 1;
	return out;
}

export function defectOutput(
	commit: string,
	rows: Row[],
): { rowsText: string; recordText: string } {
	const rowsText = canonicalJsonl(rows);
	const record = {
		app_commit: commit,
		counts: {
			by_action: countBy(rows, "action"),
			by_evidence: countBy(rows, "evidence"),
			by_subject: countBy(rows, "subject"),
			rows: rows.length,
		},
		set_digest: sha256(rowsText),
	};
	return { rowsText, recordText: canonicalJson(record) };
}

export function proofContext(root: string): ProofContext {
	const sources = new Map<string, string>();
	for (const row of setRows(root, "source-files")) {
		// A removed file is absent, and a symlink (`link:<target>`) is searched through its target.
		const linkOrRemoved =
			row.origin === "removed" || String(row.sha256).startsWith("link:");
		if (row.root === "mirror" && !linkOrRemoved)
			sources.set(String(row.path), String(row.sha256));
	}
	// A citation of the reference's generated tree reads the replay; without it the context fails.
	return {
		root,
		replay: referenceReplayRoot(root),
		commit: appCommit(root),
		sources,
	};
}

/** Every ID the registry's sets hold, plus extra IDs a later generator in this exit writes. */
export function knownIds(root: string, extra: string[] = []): Set<string> {
	return new Set([...allRows(root).keys(), ...extra]);
}

function main(): void {
	const check = process.argv.includes("--check");
	const ctx = proofContext(REPO_ROOT);
	const prereqIds = PREREQS.map((pre) => `MPR-${pre.key}`);
	const findings = defectFindings(ctx, DEFECTS, knownIds(REPO_ROOT, prereqIds));
	for (const finding of findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const output = defectOutput(ctx.commit, DEFECTS);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[BDF_ROWS, output.rowsText],
			[BDF_RECORD, output.recordText],
		],
		check,
	);
	const receipt = `rows=${DEFECTS.length} proofs=${DEFECTS.reduce((n, row) => n + (row.shown_by as Proof[]).length, 0)} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|baseline-defects|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|baseline-defects|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
