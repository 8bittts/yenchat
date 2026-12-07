// Baseline defects (`_docs/16-rebuild.md` → Phase 1 exit records): one
// `baseline-defects` row (BDF) per wrong behavior of the 1.313 reference, of
// the engine library the rebuild adopts, or of the reference test record, so
// the candidate is neither blamed for it nor made to copy it by accident.
//
// Each row carries its proofs in `shown_by`, and this generator re-checks
// every proof it can offline:
//   - `line`: a line of a file at `app.commit` (git objects), of the generated
//     mirror (whose file digest must equal its `source-files` row), or of the
//     checkout, holds the quoted text; the mirror follows the overlays, so for
//     a mirror file a later shipping change moved on, the overlay file at
//     `app.commit` stands in when its digest is the row's;
//   - `search`: a fixed-string search of the mirror's compiled Swift files
//     finds exactly the listed lines;
//   - `rows`: a clause matches exactly `count` rows of a registered set;
//   - `field`: a committed JSON file holds the value at the given keys.
// A `command` proof records a command and its output that cannot run offline.
// A row with no proof, a failed proof, or a touched or linked ID that no set
// holds fails the generator. The rows record; no fix lands here.
//
// Usage: bun scripts/rebuild/72-baseline-defects.ts [--check]
//   With the mirror absent, mirror proofs fail unless
//   YEN_ALLOW_MISSING_VENDOR_TREE=1, which skips them and says so.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { appCommit } from "./60-persisted-state";
import { ruleMatches } from "./70-inventory-coverage";
import { PREREQS } from "./73-manual-prerequisites";
import { allRows, setRows, writeOrCheck } from "./lib/exit-data";
import { gitShow, REPO_ROOT } from "./lib/host";
import { referenceBytes } from "./lib/reference-source";

export const BDF_ROWS = "rebuild/rows/baseline-defects.jsonl";
export const BDF_RECORD = "rebuild/exit/baseline-defects.json";
const MIRROR = "yen-terminal/ghostty";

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
			root: "mirror";
			dir: string;
			text: string;
			matches: string[];
	  }
	| { kind: "rows"; set: string; where: Record<string, unknown>; count: number }
	| { kind: "field"; path: string; keys: (string | number)[]; equals: unknown }
	| { kind: "command"; command: string; output: string };

const APP_ICON = "macos/Sources/Features/Custom App Icon";
const OVERLAY = "yen-terminal/overlays/macos/Sources";
const SOUND = `${OVERLAY}/Helpers/NotificationSoundManager.swift`;
const SMOKE = "scripts/native/01-macos-smoke.sh";
const NATIVE = "rebuild/native-tests.json";
const FAST = ["lanes", 0];
const PANE_FINDING = ["measurements", "finding_reset_osc133_resize"];
const PROBES = "rebuild/guest/probes";
/** The CLI files of the first-prompt fix that the fixed guest probes ran. */
const FIXED_COMMON_SHA256 =
	"fc8341d039141d70a37d6e6135c3f78db0411b3cdeeb9a0784c54a41f4881143";
const FIXED_IDENTITY_SHA256 =
	"a1194403ae23bb6d136def48dfb221eaf39a3d33356df87d7177bdca34d09db9";

/** The reviewed defects. Each proof is re-checked on every run. */
export const DEFECTS: Row[] = [
	{
		action: "operator",
		defect:
			"Two 1.313 paths fight over the CustomYENIcon preference: AppDelegate stores the applied icon name there as a cache, and the Dock tile plug-in's appIcon getter deletes that key on every read, at plug-in load and at each icon-change notice. After the plug-in runs, AppDelegate's cache misses, so a custom macos-icon is applied to the bundle again at the next launch.",
		evidence: "source-inspected",
		id: "BDF-app.icon-cache-key-removed",
		links: ["UPF-pref.custom-icon-v1"],
		notes:
			"The repeated NSWorkspace.setIcon on the bundle is read from source, not observed; whether it changes the signed bundle's seal is unverified.",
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
		action: "operator",
		defect:
			"1.313 never writes the Dock tile icon record CustomYENIcon2: its only writer, AppIconUpdater.update, has no caller in the compiled sources. The plug-in therefore reads nothing, unless an older build stored a record, and resets the Dock tile to the bundle's icon.",
		evidence: "source-inspected",
		id: "BDF-app.dock-tile-record-never-written",
		links: ["UPF-icon.colorized-v0"],
		notes:
			"Whether the Dock still shows the custom icon after quit, through the bundle icon AppDelegate sets, is unverified.",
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
		action: "operator",
		defect:
			"Every Settings write deletes an unfocused-split-opacity line from config.yen, including one the user wrote by hand, although the engine still accepts the key.",
		evidence: "source-inspected",
		id: "BDF-app.split-opacity-line-dropped",
		links: ["UPF-config.split-opacity-drop"],
		owner: "_docs/13-desktop-features.md",
		shown_by: [
			{
				kind: "line",
				root: "app",
				path: `${OVERLAY}/Features/Settings/ManagedConfigDocument.swift`,
				line: 144,
				text: 'if key == "unfocused-split-opacity" { continue }',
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
		action: "operator",
		defect:
			"A Debug or verify copy reads and writes the release copy's files: the scratchpad folder, Settings' config path and the engine's bundle_id are all the fixed com.yenchat.yen, not the running bundle's identifier. So such a copy edits the installed release's scratchpad.txt and config.yen.",
		evidence: "source-inspected",
		id: "BDF-app.copies-share-release-folder",
		links: ["UPS-config.app-support", "UPS-app-support.scratchpad"],
		notes:
			"Preferences stay per copy, because UserDefaults follows the running bundle's identifier. _docs/09-quality.md already warns about the scratchpad.",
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
				root: "app",
				path: `${OVERLAY}/Features/Settings/SettingsController.swift`,
				line: 59,
				text: "/Library/Application Support/com.yenchat.yen/config.yen",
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
			"libghostty-vt 1.0.2: after a full reset (ESC c) and then OSC 133;A, resizing the terminal from 80x24 to 100x30 loses a scrollback search match that the same output without the reset keeps. This is a library defect for Phase 4, not a YEN defect.",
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
			"The two cited lines show the unpatched call and one of the lines that already hold the marker text. The shipped app still gets the 5 s default from the engine; the defect is the vacuous check, which the candidate must not carry.",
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
		action: "operator",
		defect:
			"1.313 ships three YEN-owned shell-integration files that state they are distributed under GPLv3, because they derive from Kitty's integration scripts: zsh/.zshenv, zsh/yen-integration and bash/yen.bash. No notice file, notice manifest entry or LICENSE line names them, the app's license is MIT, and the bundle holds the GPLv3 text only inside another component's section of ThirdPartyComponents.txt. Whether the files need a notice entry of their own, a rewrite or no change is a licensing decision.",
		evidence: "executed",
		id: "BDF-app.gplv3-shell-integration-no-notice",
		links: ["BND-d6b517d0a24a", "BND-65112696f737", "BND-e5a6ead945b7"],
		notes:
			"The engine's own scripts carry the same statement upstream (src/shell-integration/bash/ghostty.bash, zsh/.zshenv and zsh/ghostty-integration), and YEN's files replace them in the bundle. The third-party resource scan asks no entry of a file whose header states a license and does not read YEN-owned resources, so no check covers these files.",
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
			"Seen in a guest reference run whose synthetic home held a PNG with a bad IDAT checksum; the window opened with no pane and no shell started. The fixture image is now valid (tests/208), so the runs no longer show it.",
		owner: "_docs/16-rebuild.md",
		shown_by: [
			{
				kind: "line",
				root: "mirror",
				path: "src/renderer/generic.zig",
				line: 2117,
				text: ".png => try wuffs.png.decode(self.alloc, contents),",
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
				line: 494,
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
				line: 86,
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
];

export interface ProofContext {
	root: string;
	commit: string;
	sources: Map<string, string>;
	allowMissingMirror: boolean;
	skipped: number;
}

function lineText(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	if (proof.root === "app") return gitShow(ctx.commit, proof.path);
	if (proof.root === "checkout") {
		const path = join(ctx.root, proof.path);
		return existsSync(path) ? readFileSync(path, "utf8") : null;
	}
	return mirrorText(ctx, proof.path);
}

/** A mirror file's text, only when its bytes are the ones the reference compiled. */
function mirrorText(ctx: ProofContext, path: string): string | null {
	const digest = ctx.sources.get(path);
	if (!digest) return null;
	return (
		referenceBytes(ctx.root, ctx.commit, path, digest)?.toString("utf8") ?? null
	);
}

function mirrorAbsent(ctx: ProofContext): boolean {
	return !existsSync(join(ctx.root, MIRROR));
}

function checkLine(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	const text = lineText(ctx, proof);
	if (text === null)
		return `${proof.root} file ${proof.path} is missing or differs from the reference`;
	const line = text.split("\n")[proof.line - 1] ?? "";
	return line.includes(proof.text)
		? null
		: `${proof.path}:${proof.line} does not hold ${JSON.stringify(proof.text)}`;
}

function checkSearch(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "search" }>,
): string | null {
	const found: string[] = [];
	for (const path of [...ctx.sources.keys()].sort()) {
		if (!path.startsWith(`${proof.dir}/`) || !path.endsWith(".swift")) continue;
		const text = mirrorText(ctx, path);
		if (text === null)
			return `mirror file ${path} is missing or differs from the reference`;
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

function usesMirror(proof: Proof): boolean {
	return (
		(proof.kind === "line" || proof.kind === "search") &&
		proof.root === "mirror"
	);
}

/** One proof's problem, or null when it holds. */
export function checkProof(ctx: ProofContext, proof: Proof): string | null {
	if (usesMirror(proof) && mirrorAbsent(ctx) && ctx.allowMissingMirror) {
		ctx.skipped++;
		return null;
	}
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
		default:
			return `unknown proof kind ${JSON.stringify((proof as { kind: unknown }).kind)}`;
	}
}

const EXECUTED_KINDS = new Set(["rows", "field", "command"]);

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
		for (const proof of Array.isArray(row.shown_by)
			? (row.shown_by as Proof[])
			: []) {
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
	return {
		root,
		commit: appCommit(root),
		sources,
		allowMissingMirror: process.env.YEN_ALLOW_MISSING_VENDOR_TREE === "1",
		skipped: 0,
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
	const receipt = `rows=${DEFECTS.length} proofs=${DEFECTS.reduce((n, row) => n + (row.shown_by as Proof[]).length, 0)} mirror_skipped=${ctx.skipped} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|baseline-defects|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|baseline-defects|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
