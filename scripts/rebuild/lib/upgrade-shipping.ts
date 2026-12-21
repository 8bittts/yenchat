// Shipping-branch tracking for the upgrade floor (`_docs/16-rebuild.md` →
// Upgrade from 1.313): every commit after `app.commit` that touches product
// code must say which upgrade acceptance rows it changes, or why it changes no
// upgrade contract.
//
// A decision is keyed by a commit's SHA, so it can only be written after the
// commit exists. The newest product commits may therefore stand without one:
// a check that failed on them would fail the declared gates on every product
// commit until a second commit landed. Two rules keep them from being lost.
// A decision may not skip an earlier product commit, which
// `tests/196-rebuild-upgrade-fixtures.test.ts` checks on every run. And the
// strict check (`64-shipping-commits.ts --check`) fails on any product commit
// without a decision; each phase exit runs it.

import { spawnSync } from "node:child_process";
import type { Finding, Row } from "../../lib/rebuild-data";

/** Paths whose change can alter what the shipped app reads or writes. */
export const PRODUCT_PATHS = [
	"yen-terminal/",
	"yen-cli/",
	"scripts/lib/",
	"scripts/02-sync-versions.sh",
	"scripts/10-update-ghostty.sh",
	"scripts/48-vendor-zmx.sh",
];

/** Rebuild data helpers live in `scripts/lib/` but never ship. */
const NOT_PRODUCT = /^scripts\/lib\/rebuild-[^/]*\.ts$/;

export function isProductPath(path: string): boolean {
	if (NOT_PRODUCT.test(path)) return false;
	return PRODUCT_PATHS.some((prefix) =>
		prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix,
	);
}

/**
 * The decision for one product commit, keyed by its full SHA: the UPG rows it
 * changes, or a reason it changes no upgrade contract. Add one entry for each
 * product commit that lands after `app.commit`.
 *
 * A row is named when the commit changes code or a binary that reads or
 * writes that row's state. Each upgrade surface the commit touches (see
 * `surfaceMap`) must be cited by a named row or appear in `unchanged`, with
 * the reason its contract does not move.
 */
export interface Decision {
	upg: string[];
	reason: string;
	unchanged?: Record<string, string>;
}

const RELOAD_HELPERS_ONLY =
	"lib/common.sh only gains canonical_executable_path, resource_root, yen_own_executable_path and yen_executable_pids, which only reload and web call, and none reads or writes a file of this surface.";

const OWN_BUNDLE_LIBS_ONLY =
	"The removed function, debug_state_set_pid, was in lib/ide/debug-targets.sh and had no caller; the added one, yen_app_support_dir in lib/common.sh, is called by config and update only.";

const GATE_ONLY =
	"Changes a vendor or release gate, a test lane or the pair manifest only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const NOTICE_CHECK =
	"Changes the license notice check and the notice generator only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const NOTICE_TEXT =
	"Changes the text of a bundled license notice only; no code the shipped app runs, so no persisted state, config or session contract moves.";

const IDE_DETECT_SAME_RESULT =
	"Replaces python3 with find and shell builtins in the first-prompt project scan and the workspace identity; the project root and the identity string stay the same for every tested input, so the records keyed by them (UPS-home.ide-records, UPS-home.ide-trust) stay reachable.";

const GIT_AVAILABILITY_CHECK =
	"Tests files for a real git before GitDrawerShellClient starts /usr/bin/git, so the tab sidebar and the split labels start no developer-tools shim; it reads and writes no persisted state, config or session data, so no upgrade contract moves.";

const DETECT_FILE_PRIVATE =
	"Changes the name and the mode of the first prompt's result file in the temporary folder, which the next prompt removes; no launch reads an older one, so no persisted state, config or session contract moves.";

const MENU_ITEMS =
	"Renames one menu item and adds one that asks macOS to open Unix executables with YEN only when the user picks it; the stored Secure Keyboard Entry choice keeps its key, so no persisted state, config or session contract moves.";

const BELL_SOUNDS =
	"Acts on bell-features values that 1.313 parses and ignores; both are off by default and no file or preference is written, so a config keeps its bytes and its parsed values.";

const ENGINE_THEMES =
	"Bundles every engine theme. 1.313 writes `theme = YEN` at launch over a name it does not bundle, so an upgraded managed config never holds one and keeps its bytes; a name in another config file starts to resolve. After a downgrade 1.313 writes `theme = YEN` over such a name again and a `light:,dark:` pair keeps its names (_docs/02-design-system.md).";

const THEME_NAME_BYTES =
	"Writes 13 accented theme file names decomposed in the app bundle, so the signature holds after a copy from the release image; a config opens a theme by either spelling, so no persisted state, config or session contract moves.";

const RELEASE_STRIP =
	"Changes the signing phase and its library: the debug map leaves two executables and the dSYMs go to a private archive. No code the shipped app runs changes, so no persisted state, config or session contract moves.";

const PATH_NAME_CHECK =
	"Stops the signing phase on a composed path name and lets the theme gate take either spelling; no code the shipped app runs, so no persisted state, config or session contract moves.";

const INHERITED_MARKER =
	"Removes two variables from the app's own environment before main. A pane's own session marker is set later and sessions keep their names and records, so a session that 1.313 started attaches as before; only a pane with an explicit command no longer joins a session that the launch named.";

const DETECT_START_FOLDERS =
	"The project search no longer starts at the home folder, a folder above it, ~/Library, /Volumes or three /System folders. In such a folder the detect now names the folder itself where it could name one project below it; each record keeps its key and is found again from inside the project, so no persisted state, config or session contract moves.";

const DETECT_HANGUP_FILE =
	"Removes the first prompt's result file when a hang-up arrives during the exit. The file is in the temporary folder and the next prompt removes it; no launch reads an older one, so no persisted state, config or session contract moves.";

const DETECT_EXIT_SIGNAL =
	"The exit hook and a newer detect end the detect's CLI, not only the subshell that started it; since c50d3a85 they signal the detect's own process group, and only while the detect is still a child of this shell. No file, preference or session record changes, so no upgrade contract moves.";

const QUALITY_EMPTY_STEPS =
	"Leaves empty lint steps in the plan and does not run them. It reads and writes no persisted state, config or session data, so no upgrade contract moves.";

const MISSING_PYTHON_STATUS =
	"Names a missing python3 in test status and in the verify command. It reads and writes no persisted state, config or session data, so no upgrade contract moves.";

const DEBUGGER_FOREGROUND_PID =
	"Records the process ID of a debugger that debug start runs in the foreground, in the pid= line the debug state file already has. A 1.313 CLI reads the same line, so no upgrade contract moves.";

const TESTS_ONLY =
	"Changes native test sources only; tests are not compiled into the shipped app, so no persisted state, config or session contract moves.";

const APP_SUPPORT_BUNDLE_ID =
	"The Scratchpad, the Settings config path, the background-image folder and the theme repair use the running bundle's identifier for their Application Support folder, and AppDelegate gives a bundle other than com.yenchat.yen an explicit config file. For com.yenchat.yen the paths are the ones 1.313 uses. The operator accepted this as the fix of BDF-app.copies-share-release-folder; the bundled CLI and the engine's CLI actions still use com.yenchat.yen.";

const SPLIT_OPACITY_KEPT =
	"Settings no longer deletes an `unfocused-split-opacity` line when it writes config.yen; 1.313 deletes it. The operator accepted this as the fix of BDF-app.split-opacity-line-dropped.";

const ICON_CACHE_KEY =
	"AppDelegate caches the applied icon under CustomYENIconApplied instead of CustomYENIcon, which the Dock tile plug-in deletes, and calls AppIconUpdater.update, which writes CustomYENIcon2 each time it applies an icon to the bundle. The operator accepted these as the fixes of BDF-app.icon-cache-key-removed and BDF-app.dock-tile-record-never-written. 1.313 reads CustomYENIcon2 in its Dock tile plug-in and never writes it, so after a downgrade the plug-in keeps the candidate's last record.";

const RUNTIME_ONLY_FIXES =
	"The other changes keep no state: the AppleScript quit event always quits, a background image that fails to decode warns, an undone window shows on the next turn with its tab title, the cursor callback also fires on a modifier change, OSC 8 links go through TerminalBrowserLinkRouter (the same terminalLinkCaptureEnabled key and values), `yen web` recognizes YENVerify.app, and the link-click AppleScript command that this commit adds is removed again by da593a77.";

const DETECT_GROUP =
	"zsh and bash start the first-prompt detect in its own process group, and the exit hook and a newer detect signal that group only while the detect is a child of this shell. The CLI is called with the same arguments, and the detect's env output (cmd_detect in yen-cli/lib/ide/workspace-summary.sh) is unchanged since app.commit. No file, preference or session record changes.";

const DETECT_APPLY_ORDER =
	"zsh and bash check that the detect has ended before they read its result file, so a result that lands during the check is applied. No file, preference or session record changes.";

const UNDO_PATCH_AND_ZMX =
	"Retires the undo-timeout patch, whose marker matched the unpatched file so it never applied (BDF-release.vacuous-patch-marker); the shipped Ghostty.Config.swift is the same. Retires the link-click AppleScript command, so the dictionary equals the one at app.commit, and tightens the patch tool's marker check. It also vendors zmx again from the same source commit with a new output digest, so the zmx copy the next release writes beside the copy a live 1.313 session's record names changes.";

const OWN_BUNDLE =
	"The bundled CLI and the engine name a copy's folder from the running bundle's identifier, yen web targets the executable its own bundle names, and a CLI split names its pane. In the release the identifier is com.yenchat.yen and the executable is the same file, so every path and target is the one the reference used; only a Debug or verify copy moves to its own folder. No build has run the change, so the two rows stay pending until a built copy is measured.";

const ZMX_FOR_OWN_BUNDLE =
	"Vendors zmx again against the engine that carries the app-support-main-bundle patch. The zmx source pin is the same; the build input id and the output digest move, so an upgrade replaces the session binary, which the two named rows measure.";

const ZMX_WITHOUT_BUILD_PATH =
	"Vendors zmx again without a caller's Zig cache path in the binary: the build of 7870e5e0 held a temporary folder path, which no copy shipped. The zmx source pin is the same and the binary differs from that build in the path string, the engine id and the signature hashes; an upgrade replaces the session binary, which the two named rows measure. The vendor install and the recipe's gates change how the file is written and checked, not what the app reads.";

const DICTATION_TICK_SEAM =
	"Names the dictation permission check's timer step and adds tests; the check does what it did before. No file, preference or session record changes.";

const DICTATION_IDLE =
	"The 4 second permission check makes no system call while dictation is idle, and each start refreshes the permission snapshot and the speech service check first. Both values live in memory only. No file, preference, permission grant or session record changes.";

const DICTATION_UNCHANGED = {
	"UPS-pref.com.yenchat.yen.dictationLiveTranscriptPreviewEnabled":
		"No changed line reads or writes the live transcript preference.",
	"UPS-pref.com.yenchat.yen.dictationPaused":
		"No changed line reads or writes the paused preference.",
	"UPS-system.grants":
		"The changed lines only choose when the grants are read. None asks for one, and the app identity that macOS ties them to is the same.",
};

const ZMX_OUTPUT_BOUND =
	"Bounds zmx's output queues and vendors zmx again. A session keeps running under the zmx copy that started it, so an upgrade does not change a running session; a session started after the upgrade uses the new binary, which the two named rows measure. No file, preference or session record format changes.";

const ZMX_WITH_STRING_GATES =
	"Vendors zmx again because the recipe is a build input. The zmx source pin and the engine are the same; the build input id and the output digest move, so an upgrade replaces the session binary, which the two named rows measure.";

const RELOAD_OWN_BUNDLE =
	"yen reload and yen config reset signal the app processes of the executable the CLI's own bundle names, and skip a CLI action of that executable. In the release that executable is the app the reference signaled, so an upgraded install reloads the same process. No file, preference or session record changes.";

const WEB_ANSWER_PLUTIL =
	"yen web reads the app's JSON answer with /usr/bin/plutil instead of python3, which is a developer-tools shim on a Mac without the Command Line Tools; the printed text and exit statuses stay the same. The answer is a temporary file under /tmp for one command, so no file, preference or session record an upgrade carries changes.";

const WEB_ANSWER_CLEANUP =
	"yen web deletes its one-command answer file under /tmp after a rejected or unreadable answer, as it already did after an accepted one, and prints the error lines with printf; the printed text and exit statuses stay the same. No file, preference or session record an upgrade carries changes.";

const WEB_FIX_MERGE =
	"Merges rebuild-webcli. Its diff against the first parent is the yen web change of 97f385e9, ab016bf0, 165dde1e and 92f9775c, each decided here: the answer is read with plutil, trimmed only at its ends and deleted after every answer, and the printed text and exit statuses stay the same. No file, preference or session record an upgrade carries changes.";

const LSP_INIT_TIMEOUT =
	"Adds YEN_IDE_LSP_INIT_TIMEOUT, the wait for a language server's answer to initialize; unset, it stays 8 seconds. The daemon script is written again at each start and its state file keeps its form, so no persisted state, config or session contract moves.";

/** Reasons for the shell integration's surfaces when only the detect code changes. */
const INTEGRATION_UNCHANGED = {
	"UPS-home.remote-terminfo":
		"The change is in the detect functions; no added or removed line names terminfo or ssh, so the terminfo install over SSH is the same.",
	"UPS-home.shell-startup":
		"The change is in the detect functions; no added or removed line names ZDOTDIR or a startup file, so the user's startup files are read as before.",
};

const NOTIFICATION_UNCHANGED =
	"The bell-sound change reads bell-features only; no added or removed line names a defaults key, so the stored notification preference is read and migrated as before.";

/** The commits of the ide-removal decision (`rebuild/decisions.json`). */
const IDE_REMOVAL_TEXT =
	"Changes the text of the README, the CLI readme, the guide, the terms and the agent files to describe YEN without the IDE features; no code the shipped app runs, so no persisted state, config or session contract moves.";

const IDE_REMOVAL_NO_STATE =
	"Removes or renames native code of the IDE features that keeps no state: no file, preference or session record an upgrade carries is read or written by it, so none moves.";

const IDE_REMOVAL_PALETTE =
	"The palette no longer searches files, content, diagnostics or history and no longer reads the workspace trust and history files under ~/.config/yen/ide; those files stay as the upgrade found them, and the palette's action search keeps no state.";

const IDE_REMOVAL_REVIEW =
	"The PR review and merge conflict windows, and the evidence they wrote under the IDE state folder, are gone; the files 1.313 wrote stay as the upgrade found them.";

const IDE_REMOVAL_CLI =
	"`yen ide` and `yen agents` become a stub that prints the retired-command line and exits 127, so a 1.313 shell that a persistent session keeps reaches the stub, and YEN never reads, writes, moves or deletes ~/.config/yen/ide or ~/.config/yen/agents.";

const IDE_REMOVAL_HOOKS =
	"New zsh and bash shells start no IDE detect, history or env hook and export no YEN_IDE variable; a shell a persistent session keeps runs 1.313's hooks, which reach the stub of `yen ide`.";

const IDE_REMOVAL_HANDOFF =
	"The file browser's edit key calls the editor handoff helper at its new bundle path from the same bundle; it keeps no state, so no file, preference or session record moves.";

const IDE_REMOVAL_RELEASE =
	"Changes the release gates and the bundle's CLI resource copy so the bundle no longer carries the IDE library and fixtures; no file, preference or session record an upgrade carries moves.";

export const DECISIONS: Record<string, Decision> = {
	"3df0c2877af04152209844b107c3239013e00273": { upg: [], reason: GATE_ONLY },
	f63c170efe7a40b0152a91f47d8d297f72081622: { upg: [], reason: GATE_ONLY },
	"32a42cec70d89f4d0574226ee21dfef72cfb9382": { upg: [], reason: GATE_ONLY },
	c415d490f4ead4268d4ce15171413b66d94b1946: { upg: [], reason: GATE_ONLY },
	fb74288fc43874f03f028b89e3c6c1bd69c8bb88: { upg: [], reason: GATE_ONLY },
	e4ccb8632c4987dfa472d7f7ac7c188b9d284683: { upg: [], reason: GATE_ONLY },
	a4673fc428c67e19ff8925df4f8757c387c684ad: { upg: [], reason: NOTICE_CHECK },
	"9c07f091f9096b0a3790dc8554f2d44c41ffcc69": { upg: [], reason: NOTICE_CHECK },
	"6aa8e8c37d106f613700da8cd53034f338c545ad": { upg: [], reason: NOTICE_CHECK },
	"72ba4d29fae6e5f375601d315429c5ae6e136966": { upg: [], reason: NOTICE_TEXT },
	b4a7ed17bdb6f9d548f6fb68c1fbcd4c177b82b3: { upg: [], reason: NOTICE_TEXT },
	f33fbcc06918b6d61fd7bc69d27468579865b495: { upg: [], reason: GATE_ONLY },
	d08a4bc1be51e4b291ee0c886859dde2bc50124c: {
		upg: ["UPG-home.agents", "UPG-home.ide-records"],
		reason: IDE_DETECT_SAME_RESULT,
	},
	"9f1e6536fa71f1cacb969b6db6af9225ca6e812a": {
		upg: ["UPG-home.ide-records"],
		reason: IDE_DETECT_SAME_RESULT,
		unchanged: {
			"UPS-home.agents":
				"The commit changes only the first-prompt project scan in lib/ide/common.sh, and commands/core/agents makes no ide_detect call.",
		},
	},
	a28f30d58b48c17f6b76983a510db0fc19f3aba7: {
		upg: [],
		reason: GIT_AVAILABILITY_CHECK,
	},
	"81388719fe327845e2ac0a364ebb1e2a60aabb33": {
		upg: [],
		reason: GIT_AVAILABILITY_CHECK,
	},
	"338955ee1878c53adcfb461c049f52d7051aabf0": { upg: [], reason: TESTS_ONLY },
	// The consolidation of six retired branches: their reviewed decisions and
	// the changes no earlier decision named.
	"9922a60554bd5d03278990475e7b550bda90c6be": {
		upg: [
			"UPG-app-support.backgrounds",
			"UPG-app-support.scratchpad",
			"UPG-config.app-support",
			"UPG-config.themes",
			"UPG-downgrade",
			"UPG-floor.config.split-opacity-drop",
			"UPG-floor.icon.colorized-v0",
			"UPG-floor.pref.custom-icon-v1",
			"UPG-home.ide-records",
		],
		reason: [
			APP_SUPPORT_BUNDLE_ID,
			SPLIT_OPACITY_KEPT,
			ICON_CACHE_KEY,
			ENGINE_THEMES,
			MENU_ITEMS,
			BELL_SOUNDS,
			THEME_NAME_BYTES,
			PATH_NAME_CHECK,
			RELEASE_STRIP,
			INHERITED_MARKER,
			DETECT_FILE_PRIVATE,
			DETECT_HANGUP_FILE,
			DETECT_EXIT_SIGNAL,
			DETECT_START_FOLDERS,
			QUALITY_EMPTY_STEPS,
			MISSING_PYTHON_STATUS,
			DEBUGGER_FOREGROUND_PID,
			NOTICE_CHECK,
			RUNTIME_ONLY_FIXES,
		].join(" "),
		unchanged: {
			...INTEGRATION_UNCHANGED,
			"UPF-pref.expanded-services": NOTIFICATION_UNCHANGED,
			"UPS-pref.YENNotificationBannerWhenFocused": NOTIFICATION_UNCHANGED,
			"UPS-pref.YENNotificationDelivery.any": NOTIFICATION_UNCHANGED,
			"UPS-pref.YENNotificationSound.any": NOTIFICATION_UNCHANGED,
			"UPS-pref.YENNotificationSoundWhenFocused": NOTIFICATION_UNCHANGED,
			"UPS-pref.YENNotificationVolume.any": NOTIFICATION_UNCHANGED,
			"UPS-pref.SecureInput":
				"The menu item is renamed; the outlet and the stored SecureInput key are the same, and no added or removed AppDelegate line names it.",
			"UPS-pref.TerminalDefaultLevel":
				"No added or removed AppDelegate line names TerminalDefaultLevel or the window level.",
			"UPS-system.grants":
				"SettingsController changes only resolveConfigPath; no added or removed line asks for or reads a permission.",
			"UPS-home.agents":
				"No added or removed line in the five yen-cli/lib/ide files names the agents folder (.config/yen/agents or YEN_AGENTS_STATE_DIR).",
		},
	},
	c50d3a853efb010b7ce479be66256a449db5e202: {
		upg: [],
		reason: DETECT_GROUP,
		unchanged: INTEGRATION_UNCHANGED,
	},
	da593a77ec21c19bd469b1a000ca5b12b71798ae: {
		upg: ["UPG-live-session", "UPG-session.binaries"],
		reason: UNDO_PATCH_AND_ZMX,
		unchanged: {
			"UPS-config.custom-icon":
				"The retired patch targets Ghostty.Config.swift but never applied, so the file the app compiles is the same and macos-custom-icon is read as before.",
		},
	},
	"0750a7da2985a56922eb7b82a9f4105da803f2ba": {
		upg: [],
		reason: DETECT_APPLY_ORDER,
		unchanged: INTEGRATION_UNCHANGED,
	},
	"1c0a1a46c8a802c558287e2dc0b21060fa93d31c": {
		upg: [],
		reason: LSP_INIT_TIMEOUT,
		unchanged: {
			"UPS-home.agents":
				"lib/ide/lsp.sh only reads YEN_IDE_LSP_INIT_TIMEOUT for the initialize wait; the LSP state file keeps its form and no line names the agents folder.",
			"UPS-home.ide-records":
				"lib/ide/lsp.sh only reads YEN_IDE_LSP_INIT_TIMEOUT for the initialize wait; the LSP state file it writes keeps its keys and form.",
		},
	},
	"7870e5e0030f74b0cac5223b512b509a1edff3ba": {
		upg: ["UPG-live-session", "UPG-session.binaries"],
		reason: ZMX_FOR_OWN_BUNDLE,
	},
	f770d404f0f13e677eb766d9daebe5f6c0bd28ad: {
		upg: ["UPG-live-session", "UPG-session.binaries"],
		reason: ZMX_WITHOUT_BUILD_PATH,
	},
	cb523c0dbb05947c387361c7af75992a1f681182: {
		upg: ["UPG-home.install-location"],
		reason: RELOAD_OWN_BUNDLE,
		unchanged: Object.fromEntries(
			[
				"UPS-config.app-support",
				"UPS-home.agents",
				"UPS-home.claude-statusline-block",
				"UPS-home.ide-records",
				"UPS-session.socket-dir",
			].map((id) => [id, RELOAD_HELPERS_ONLY]),
		),
	},
	"2eac4b81820462a2838b975598e0ceae895c2f5b": {
		upg: [],
		reason: DICTATION_TICK_SEAM,
		unchanged: DICTATION_UNCHANGED,
	},
	b47752d6a8630ee79029f04a673ff0b0db14886c: {
		upg: [],
		reason: DICTATION_IDLE,
		unchanged: DICTATION_UNCHANGED,
	},
	"8e3ad710d2e0a23f4c0300b01ced122b91b2d0ce": {
		upg: [],
		reason: GATE_ONLY,
	},
	ead963b43fcca59484abf6696f8caac623679efb: {
		upg: ["UPG-live-session", "UPG-session.binaries"],
		reason: ZMX_WITH_STRING_GATES,
	},
	"1aeb122cca90aa02ee799d5723881a46b197abfc": {
		upg: ["UPG-live-session", "UPG-session.binaries"],
		reason: ZMX_OUTPUT_BOUND,
	},
	"8ca33e0ebb11438f677639a1d7653452d8539f18": {
		upg: ["UPG-config.app-support", "UPG-home.install-location"],
		reason: OWN_BUNDLE,
		unchanged: Object.fromEntries(
			[
				"UPS-home.agents",
				"UPS-home.claude-statusline-block",
				"UPS-home.ide-records",
				"UPS-session.socket-dir",
			].map((id) => [id, OWN_BUNDLE_LIBS_ONLY]),
		),
	},
	"97f385e997e443a660d66d8a2dccf2dfe3f5a71f": {
		upg: [],
		reason: WEB_ANSWER_PLUTIL,
	},
	ab016bf0f225b2e4468fe4c5a6dc018a32404fe8: {
		upg: [],
		reason: WEB_ANSWER_PLUTIL,
	},
	"165dde1e3d1cf7062d3a4396146240464ae4b393": {
		upg: [],
		reason: WEB_ANSWER_CLEANUP,
	},
	"92f9775cb74102014364e4df02dc2ed0ecb1e4ab": {
		upg: [],
		reason: WEB_ANSWER_CLEANUP,
	},
	"1fc35a92ff9a4add782df0062be3759bf49a20ed": {
		upg: [],
		reason: WEB_FIX_MERGE,
	},
	"65f3c4b291a553497e740b728459b33ee26534c7": {
		upg: [],
		reason: IDE_REMOVAL_TEXT,
	},
	"3c87b421c25b2d8e2ab6a3dbe0579cac22edaef2": {
		upg: [],
		reason: IDE_REMOVAL_NO_STATE,
	},
	aefa6e996bccfdc1760edb03ae000ad9b0a6220f: {
		upg: [
			"UPG-home.ide-records.after-ide-removal",
			"UPG-home.ide-trust.after-ide-removal",
		],
		reason: IDE_REMOVAL_PALETTE,
	},
	"5cfc4b58b085ef10ed6cd0951722d0fbc4ad2ead": {
		upg: ["UPG-home.ide-records.after-ide-removal"],
		reason: IDE_REMOVAL_REVIEW,
	},
	a813e65ea611cb4be80b785b4add8813ebc67b1a: {
		upg: [],
		reason: IDE_REMOVAL_NO_STATE,
	},
	ef77e0aeaf3ecb6b02651b562b93ba1151dea038: {
		upg: [],
		reason: IDE_REMOVAL_NO_STATE,
	},
	"6ffb1f8584b27fdf1646cb257c5b14415e80aa91": {
		upg: [],
		reason: IDE_REMOVAL_NO_STATE,
	},
	"44866ec12b7cc357c5435653a288e367d56d92b9": {
		upg: [],
		reason: IDE_REMOVAL_HANDOFF,
		unchanged: {
			"UPS-home.agents":
				"The helper moved from lib/ide to lib; it keeps its state in shell variables and reads or writes nothing under ~/.config/yen/agents.",
			"UPS-home.ide-records":
				"The helper moved from lib/ide to lib; it keeps its state in shell variables and reads or writes nothing under ~/.config/yen/ide.",
		},
	},
	"1844d03efc3f6476f25950e55a27fcfd89a3314c": {
		upg: [
			"UPG-home.agents.after-ide-removal",
			"UPG-home.ide-records.after-ide-removal",
			"UPG-home.ide-trust.after-ide-removal",
			"UPG-kept-shell-cli",
		],
		reason: IDE_REMOVAL_CLI,
	},
	"012db47c12070dc01003060dc498e3f244df3830": {
		upg: ["UPG-kept-shell-cli"],
		reason: IDE_REMOVAL_HOOKS,
		unchanged: {
			"UPS-home.remote-terminfo":
				"The change removes the IDE hooks; no added or removed line names terminfo or ssh, so the terminfo install over SSH is the same.",
			"UPS-home.shell-startup":
				"The change removes the IDE hooks; no added or removed line names ZDOTDIR or a startup file, so the user's startup files are read as before.",
		},
	},
	e4f708128216614045603e473512ca6030c890e0: {
		upg: [],
		reason: IDE_REMOVAL_RELEASE,
	},
};

export interface ProductCommit {
	commit: string;
	subject: string;
	paths: string[];
}

function git(root: string, args: string[], input?: string): string {
	const result = spawnSync("git", ["-C", root, ...args], {
		encoding: "utf8",
		input,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
	}
	return result.stdout;
}

/** The first character of a commit line. Git quotes a path that starts with it, so no path line does. */
const COMMIT_LINE = "\u0001";

/** Product commits in `from..to`, oldest first; a merge counts by its own diff against its first parent. */
export function productCommits(
	root: string,
	from: string,
	to = "HEAD",
): ProductCommit[] {
	const list = git(root, ["rev-list", "--reverse", `${from}..${to}`]);
	if (list.trim() === "") return [];
	// One diff-tree process reads the whole list, so the cost is not one process
	// for each commit. `--diff-merges=first-parent` gives a merge one diff;
	// `-m --first-parent` prints its diff against each parent.
	const lines = git(
		root,
		[
			"diff-tree",
			"--stdin",
			`--format=${COMMIT_LINE}%H %s`,
			"--name-only",
			"-r",
			"--diff-merges=first-parent",
			"--no-renames",
		],
		list,
	).split("\n");
	const out: ProductCommit[] = [];
	let current: ProductCommit | null = null;
	for (const line of lines) {
		if (line.startsWith(COMMIT_LINE)) {
			const [commit = "", ...subject] = line.slice(1).split(" ");
			current = { commit, subject: subject.join(" ").trim(), paths: [] };
			out.push(current);
		} else if (current && isProductPath(line)) current.paths.push(line);
	}
	return out
		.filter((c) => c.paths.length > 0)
		.map((c) => ({ ...c, paths: [...new Set(c.paths)].sort() }));
}

/**
 * The upgrade surfaces: each UPS or UPF row that a UPG row cites, with the
 * files that read or write its state (UPS `readers` and `writers`, UPF
 * `sources`) and the CLI files those run (UPS `runs`). Built from the committed rows only, so no path is typed here.
 */
export interface SurfaceMap {
	/** file → surface ids, sorted */
	files: Map<string, string[]>;
	/** every surface id */
	ids: Set<string>;
	/** UPG id → the ids it cites */
	cites: Map<string, string[]>;
}

const strings = (value: unknown): string[] =>
	Array.isArray(value) ? value.map(String) : [];

export function surfaceMap(ups: Row[], upf: Row[], upg: Row[]): SurfaceMap {
	const cites = new Map(upg.map((row) => [String(row.id), strings(row.cites)]));
	const cited = new Set([...cites.values()].flat());
	const byFile = new Map<string, Set<string>>();
	const ids = new Set<string>();
	const add = (id: string, files: string[]) => {
		if (!cited.has(id)) return;
		ids.add(id);
		for (const file of files) {
			const set = byFile.get(file) ?? new Set<string>();
			set.add(id);
			byFile.set(file, set);
		}
	};
	for (const row of ups)
		add(String(row.id), [
			...strings(row.readers),
			...strings(row.writers),
			...strings(row.runs),
		]);
	for (const row of upf) add(String(row.id), strings(row.sources));
	const files = new Map(
		[...byFile].map(([file, set]) => [file, [...set].sort()] as const),
	);
	return { files, ids, cites };
}

const PATCH_PLAN = "scripts/lib/overlay-patch-plan.json";
const PATCH_PHASE = "scripts/lib/overlay-phases/07-patches.sh";
const PATCHES = "scripts/lib/patches/";
/** The overlay driver runs in `yen-terminal/` and copies `overlays/*` over `ghostty/` (06-copy.sh). */
const OVERLAY_ROOT = "yen-terminal/";
const OVERLAYS = "yen-terminal/overlays/";
const MIRROR = "yen-terminal/ghostty/";

function showAt(root: string, rev: string, path: string): string | null {
	const result = spawnSync("git", ["-C", root, "show", `${rev}:${path}`], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	return result.status === 0 ? result.stdout : null;
}

/**
 * One way a commit can reach a mirror file without naming it: a patch plan
 * entry (its patch files are the inputs) or a patcher line in 07-patches.sh
 * (its script is the input). `text` changes when the route itself changes.
 */
interface Route {
	text: string;
	target: string;
	inputs: string[];
}

function planRoutes(root: string, rev: string, out: Map<string, Route>): void {
	const planText = showAt(root, rev, PATCH_PLAN);
	if (planText === null) return;
	const entries = JSON.parse(planText) as Record<
		string,
		{ target?: string; arguments?: string[] }
	>;
	for (const [name, entry] of Object.entries(entries)) {
		const inputs = (entry.arguments ?? []).flatMap((arg) =>
			[...arg.matchAll(/\$PATCHES_DIR\/([^:\s]+)/g)].map(
				(match) => PATCHES + match[1],
			),
		);
		out.set(`plan:${name}`, {
			text: JSON.stringify(entry),
			target: OVERLAY_ROOT + String(entry.target ?? ""),
			inputs,
		});
	}
}

/** `NAME="ghostty/..."` then `python3 "$REPO_ROOT/scripts/lib/x.py" "$NAME"`. */
function patcherRoutes(
	root: string,
	rev: string,
	out: Map<string, Route>,
): void {
	const phase = showAt(root, rev, PATCH_PHASE) ?? "";
	const vars = new Map<string, string>();
	for (const match of phase.matchAll(/^([A-Z_][A-Z0-9_]*)="([^"$]+)"$/gm))
		vars.set(match[1] ?? "", match[2] ?? "");
	for (const match of phase.matchAll(
		/python3 "\$REPO_ROOT\/(scripts\/lib\/[^"]+\.py)" "\$([A-Z_][A-Z0-9_]*)"/g,
	)) {
		const script = match[1] ?? "";
		const target = vars.get(match[2] ?? "");
		if (!target) continue;
		out.set(`patcher:${script} ${target}`, {
			text: "",
			target: OVERLAY_ROOT + target,
			inputs: [script],
		});
	}
}

function routesAt(root: string, rev: string): Map<string, Route> {
	const out = new Map<string, Route>();
	planRoutes(root, rev, out);
	patcherRoutes(root, rev, out);
	return out;
}

/** A route reaches its target when the route changed or one of its inputs did. */
function routeReaches(
	a: Route | undefined,
	b: Route | undefined,
	changed: Set<string>,
): boolean {
	if (a?.text !== b?.text) return true;
	return [a, b].some((route) =>
		(route?.inputs ?? []).some((input) => changed.has(input)),
	);
}

/** The files a commit's change reaches: its paths, the mirror copy of an overlay, and the targets of changed patches and patchers. */
export function surfaceFiles(
	root: string,
	commit: string,
	paths: string[],
): string[] {
	const out = new Set<string>();
	for (const path of paths) {
		out.add(path);
		if (path.startsWith(OVERLAYS))
			out.add(MIRROR + path.slice(OVERLAYS.length));
	}
	const before = routesAt(root, `${commit}^`);
	const after = routesAt(root, commit);
	const changed = new Set(paths);
	for (const key of new Set([...before.keys(), ...after.keys()])) {
		const a = before.get(key);
		const b = after.get(key);
		if (!routeReaches(a, b, changed)) continue;
		if (a) out.add(a.target);
		if (b) out.add(b.target);
	}
	return [...out].sort();
}

/** commit → the surface ids its change reaches, sorted. */
export function commitSurfaces(
	root: string,
	commits: ProductCommit[],
	map: SurfaceMap,
): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const commit of commits) {
		const ids = new Set<string>();
		for (const file of surfaceFiles(root, commit.commit, commit.paths))
			for (const id of map.files.get(file) ?? []) ids.add(id);
		out[commit.commit] = [...ids].sort();
	}
	return out;
}

export interface Surfaces {
	map: SurfaceMap;
	touched: Record<string, string[]>;
}

function surfaceFindings(
	commit: string,
	decision: Decision,
	surfaces: Surfaces,
): Finding[] {
	const findings: Finding[] = [];
	const touched = surfaces.touched[commit] ?? [];
	const unchanged = decision.unchanged ?? {};
	const covered = new Set(
		decision.upg.flatMap((id) => surfaces.map.cites.get(id) ?? []),
	);
	for (const id of touched) {
		if (covered.has(id) || id in unchanged) continue;
		findings.push({
			where: commit,
			problem: `touches ${id}, which no named row cites and no unchanged entry explains`,
		});
	}
	for (const [id, why] of Object.entries(unchanged)) {
		let problem = "";
		if (!surfaces.map.ids.has(id))
			problem = `unchanged ${id} is not an upgrade surface`;
		else if (!touched.includes(id))
			problem = `unchanged ${id} is a surface the commit does not touch`;
		else if (why.trim() === "") problem = `unchanged ${id} gives no reason`;
		if (problem) findings.push({ where: commit, problem });
	}
	return findings;
}

function decisionFindings(
	commit: ProductCommit,
	decision: Decision,
	upgIds: Set<string>,
	surfaces?: Surfaces,
): Finding[] {
	const findings: Finding[] = [];
	if (decision.upg.length === 0 && decision.reason.trim() === "") {
		findings.push({
			where: commit.commit,
			problem: "decision names no row and no reason",
		});
	}
	for (const id of decision.upg) {
		if (!upgIds.has(id))
			findings.push({ where: commit.commit, problem: `unknown ${id}` });
	}
	if (surfaces)
		findings.push(...surfaceFindings(commit.commit, decision, surfaces));
	return findings;
}

/**
 * Findings for product commits (oldest first) and their decisions. A product
 * commit with no decision is a finding when a later product commit has one,
 * and always when `strict` is set; the newest undecided commits pass otherwise.
 */
export function shippingFindings(
	commits: ProductCommit[],
	decisions: Record<string, Decision>,
	upgIds: Set<string>,
	strict = false,
	surfaces?: Surfaces,
): Finding[] {
	const findings: Finding[] = [];
	const seen = new Set(commits.map((c) => c.commit));
	const lastDecided = commits.reduce(
		(last, commit, index) => (decisions[commit.commit] ? index : last),
		-1,
	);
	commits.forEach((commit, index) => {
		const decision = decisions[commit.commit];
		if (decision) {
			findings.push(...decisionFindings(commit, decision, upgIds, surfaces));
		} else if (strict || index < lastDecided) {
			findings.push({
				where: commit.commit,
				problem: `product commit without an upgrade decision: ${commit.subject}`,
			});
		}
	});
	for (const commit of Object.keys(decisions)) {
		if (!seen.has(commit)) {
			findings.push({
				where: commit,
				problem: "decision for a commit outside the range",
			});
		}
	}
	return findings;
}
