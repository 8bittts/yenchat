// Rules for the generated-tree predicates of the overlay pipeline, the
// release build and the branding gate (`_docs/16-rebuild.md` → Generated-tree
// predicates). Most of these scripts run from `yen-terminal/` or inside the
// mirror, so their paths are relative (`lib/shell-cwd.ts`).
//
// A `manifest` rule is guarded by `GHOSTTY_REQUIRED_PATHS`
// (`scripts/lib/ghostty-paths.sh`): `04-verify-branding.sh`, which
// `build-release.sh` runs after the build, fails the release when a listed
// path is absent. For a rename or a conditional rewrite, the listed path is
// the file the step produces, so an upstream file that moved fails the
// release instead of leaving the step silently undone.

import type { Rule } from "../11-gate-predicates";

const B04 = "scripts/04-verify-branding.sh";
const RENAMES = "scripts/lib/overlay-phases/02-renames.sh";
const PREFLIGHT = "scripts/lib/overlay-rename-preflight.sh";
const BRANDING = "scripts/lib/overlay-branding.sh";
const PHASES = "scripts/lib/overlay-phases";
const VERIFY = "scripts/lib/overlay-verification.sh";
const D05 = "scripts/05-detect-failures.sh";
const FLOOR = "scripts/lib/verify-macos-floor.sh";

const RELEASE_REASON =
	"04-verify-branding.sh fails the release when a path GHOSTTY_REQUIRED_PATHS lists is absent.";

function produces(
	file: string,
	id: string,
	match: RegExp,
	targets: string[],
	what = "Renames the upstream file when it exists; an absent source leaves nothing to rename.",
): Rule {
	return {
		id,
		file,
		match,
		behavior: "guarded",
		reason: `${what} The result is required: ${RELEASE_REASON}`,
		manifest: targets,
	};
}

function required(file: string, id: string, match: RegExp, what: string): Rule {
	return {
		id,
		file,
		match,
		behavior: "guarded",
		reason: `${what} ${RELEASE_REASON}`,
		manifest: "site",
	};
}

function text(
	file: string,
	id: string,
	match: RegExp,
	reason: string,
	guardIn: string,
	guard: string,
): Rule {
	return {
		id,
		file,
		match,
		behavior: "guarded",
		reason,
		guardIn,
		guard: () => guard,
	};
}

function plain(
	file: string,
	id: string,
	match: RegExp,
	behavior: Rule["behavior"],
	reason: string,
): Rule {
	return { id, file, match, behavior, reason };
}

const CAI = "ghostty/macos/Sources/Features/Custom App Icon";
const SDEF_GUARD = "ERROR: AppleScript dictionary rename missing";
const APPLESCRIPT_DIR = "ghostty/macos/Sources/Features/AppleScript";

const BRANDING_RULES: Rule[] = [
	required(
		B04,
		"04.manifest",
		/^(?!if \[ -d "\$APPLE_SCRIPT_DIR" \] \|\|)(?!.*(?:\|\| add_issue|\] && add_issue|_OK=\$\(\(|\[ -z "\$PBXPROJ_PATH" \]|APPLE_SCRIPT_SDEF|LAZYGIT_VENDOR_BIN))/,
		"The branding check runs only when its subject exists.",
	),
	plain(
		B04,
		"04.requires",
		/(?:\] \|\| add_issue|^\[ ! -f "[^"]+" \] && add_issue)/,
		"fails",
		"An absent path raises an issue, and the gate ends non-zero when any issue was raised.",
	),
	plain(
		B04,
		"04.forbids",
		/^\[ -f "[^"]+" \] && add_issue/,
		"absence-required",
		"The retired path must be absent; its presence raises an issue.",
	),
	{
		id: "04.counted",
		file: B04,
		match: /&& (DICTATION|SETTINGS|TABSIDEBAR)_OK=/,
		behavior: "guarded",
		reason:
			"Counts the feature files that exist; a count below the expected number raises an issue.",
		guard: (m) => `[ "$${m[1] as string}_OK" -lt`,
	},
	{
		id: "04.applescript-any",
		file: B04,
		match: /^if \[ -d "\$APPLE_SCRIPT_DIR" \] \|\|/,
		behavior: "guarded",
		reason: `Runs the AppleScript checks when any AppleScript path exists; the folder is required. ${RELEASE_REASON}`,
		manifest: [APPLESCRIPT_DIR],
	},
	{
		...text(
			B04,
			"04.applescript-sdef",
			/^if \[ -f "\$APPLE_SCRIPT_(?:OVERLAY_)?SDEF" \] && \[/,
			"Compares or parses YEN.sdef only when it exists; the same block raises an issue when it is absent.",
			B04,
			'[ ! -f "$APPLE_SCRIPT_SDEF" ] && add_issue',
		),
		evidence: "executed",
	},
	{
		id: "04.pbxproj-fallback",
		file: B04,
		match: /^\[ -z "\$PBXPROJ_PATH" \]/,
		behavior: "guarded",
		reason: `Falls back to the pre-rename project name; the renamed project is required. ${RELEASE_REASON}`,
		manifest: ["ghostty/macos/YEN.xcodeproj/project.pbxproj"],
	},
	{
		...text(
			B04,
			"04.lazygit",
			/LAZYGIT_VENDOR_BIN/,
			"Checks the vendored lazygit binary; its else branch raises an issue when the binary is absent.",
			B04,
			'add_issue "Lazygit vendor binary missing',
		),
		evidence: "executed",
	},
];

const RENAME_RULES: Rule[] = [
	produces(RENAMES, "02.src-build", /^if \[ -d "src\/build" \]; then$/, [
		"ghostty/src/build",
	]),
	produces(RENAMES, "02.cli", /src\/cli\/ghostty\.zig/, [
		"ghostty/src/cli/yen.zig",
	]),
	produces(RENAMES, "02.main", /src\/main_ghostty\.zig/, [
		"ghostty/src/main_yen.zig",
	]),
	produces(RENAMES, "02.terminfo", /src\/terminfo\/ghostty\.zig/, [
		"ghostty/src/terminfo/yen.zig",
	]),
	produces(RENAMES, "02.mdgen", /src\/build\/mdgen/, [
		"ghostty/src/build/mdgen",
	]),
	produces(RENAMES, "02.include-dir", /"include\/ghostty"/, [
		"ghostty/include/yen",
	]),
	produces(RENAMES, "02.include-header", /"include\/ghostty\.h"/, [
		"ghostty/include/yen.h",
	]),
	produces(
		RENAMES,
		"02.cmake",
		/dist\/cmake/,
		["ghostty/dist/cmake/yen-vt-config.cmake.in"],
		"Renames and checks the libghostty-vt CMake template when its folder exists.",
	),
	produces(
		RENAMES,
		"02.macos",
		/^if \[ -d "macos" \]; then$/,
		["ghostty/macos"],
		"Runs the macOS renames when the folder exists.",
	),
	produces(
		RENAMES,
		"02.entitlements-release-local",
		/GhosttyReleaseLocal\.entitlements/,
		["ghostty/macos/YENReleaseLocal.entitlements"],
	),
	produces(RENAMES, "02.entitlements", /^\[ -f "Ghostty\.entitlements" \]/, [
		"ghostty/macos/YEN.entitlements",
	]),
	produces(RENAMES, "02.entitlements-debug", /GhosttyDebug\.entitlements/, [
		"ghostty/macos/YENDebug.entitlements",
	]),
	produces(RENAMES, "02.info-plist", /Ghostty-Info\.plist/, [
		"ghostty/macos/YEN-Info.plist",
	]),
	text(
		RENAMES,
		"02.sdef",
		/^\[ -f "Ghostty\.sdef" \]/,
		"Renames the AppleScript dictionary when it exists; verify_overlay_renames exits 1 when the AppleScript folder exists without YEN.sdef.",
		PREFLIGHT,
		SDEF_GUARD,
	),
	produces(RENAMES, "02.xctestplan", /xctestplan/, [
		"ghostty/macos/YEN.xctestplan",
	]),
	produces(RENAMES, "02.sources", /Sources\/Ghostty/, [
		"ghostty/macos/Sources/YEN",
	]),
	produces(RENAMES, "02.uitests", /UITests/, ["ghostty/macos/YENUITests"]),
	produces(RENAMES, "02.xcodeproj", /^\[ -d "Ghostty\.xcodeproj" \]/, [
		"ghostty/macos/YEN.xcodeproj/project.pbxproj",
	]),
	produces(RENAMES, "02.bridging-header", /bridging-header/, [
		"ghostty/macos/Sources/App/yen-bridging-header.h",
	]),
	text(
		RENAMES,
		"02.applescript-mods",
		/Ghostty\.Input\.Mods\+AppleScript/,
		"Renames the AppleScript modifiers extension when it exists; verify_overlay_renames exits 1 when the AppleScript folder exists without the renamed file.",
		PREFLIGHT,
		"ERROR: AppleScript modifiers extension rename missing",
	),
	produces(RENAMES, "02.custom-app-icon", /cai_path/, [
		`${CAI}/ColorizedYENIcon.swift`,
		`${CAI}/ColorizedYENIconImage.swift`,
		`${CAI}/ColorizedYENIconView.swift`,
	]),
	produces(RENAMES, "02.scheme", /Ghostty\.xcscheme/, [
		"ghostty/macos/YEN.xcodeproj/xcshareddata/xcschemes/YEN.xcscheme",
	]),
	produces(
		PREFLIGHT,
		"preflight.old-names",
		/find "src\/build/,
		["ghostty/src/build", "ghostty/src/build/mdgen"],
		"Looks for unrenamed files in the folder; an absent folder has none.",
	),
	required(
		PREFLIGHT,
		"preflight.converged",
		/^\[ -[fd] "/,
		"Part of the converged-state check, which runs only on a rerun with fewer than 11 renames.",
	),
	plain(
		PREFLIGHT,
		"preflight.stale",
		/^\[ ! -[fd] "|^if \[ -f "macos\/Ghostty\.sdef" \] \|\|/,
		"absence-required",
		"The pre-rename name must be absent; its presence fails the converged-state or AppleScript check.",
	),
	{
		id: "preflight.applescript-any",
		file: PREFLIGHT,
		match: /^if \[ -d "macos\/Sources\/Features\/AppleScript" \] \|\|/,
		behavior: "guarded",
		reason: `Runs the AppleScript rename checks when any AppleScript path exists; the folder is required. ${RELEASE_REASON}`,
		manifest: [APPLESCRIPT_DIR],
	},
	plain(
		PREFLIGHT,
		"preflight.applescript-required",
		/^if \[ ! -f "macos\//,
		"fails",
		"Exits 1.",
	),
];

const PIPELINE_RULES: Rule[] = [
	produces(
		BRANDING,
		"branding.project",
		/^(?:if|elif) \[ -f "macos\/(?:YEN|Ghostty)\.xcodeproj\/project\.pbxproj" \]; then$/,
		["ghostty/macos/YEN.xcodeproj/project.pbxproj"],
		"Picks the project file to restore paths in; the pre-rename name is a fallback.",
	),
	required(
		BRANDING,
		"branding.rewrite",
		/^if \[ -f "\$(?:VERSION_ZIG|HELPGEN_ACTIONS_ZIG|EXTRA_VIM_ZIG|EXTRA_BASH_ZIG|CONFIG_TEMPLATE|SHADER_PREFIX|PBXPROJ)" \]/,
		"Rewrites or spot-checks the file only when it exists.",
	),
	text(
		`${PHASES}/01-branding.sh`,
		"01.sdef",
		/Ghostty\.sdef/,
		"Brands the pre-rename dictionary when it exists; verify_overlay_renames exits 1 when the AppleScript folder exists without YEN.sdef.",
		PREFLIGHT,
		SDEF_GUARD,
	),
	plain(
		`${PHASES}/01-branding.sh`,
		"01.stale-package",
		/Package\.swift/,
		"not-a-gate",
		"Cleanup: removes a retired file when a copy left one; absent is the intended state.",
	),
	required(
		`${PHASES}/03-project.sh`,
		"03.rewrite",
		/^if \[ -f "(?:include\/module\.modulemap|\$INFO_PLIST)" \]; then$/,
		"Rewrites the file only when it exists.",
	),
	produces(
		`${PHASES}/04-icons.sh`,
		"04-icons.source",
		/Ghostty\.icon/,
		["ghostty/images/YEN.icon/icon.json"],
		"Replaces the upstream icon when it exists.",
	),
	required(
		`${PHASES}/04-icons.sh`,
		"04-icons.app-icon",
		/APP_ICON_DIR/,
		"Copies the app icon only when the folder exists.",
	),
	text(
		`${PHASES}/05-emoji.sh`,
		"05.quick-terminal",
		/QuickTerminal\.xib/,
		"Removes the ghost emoji from the Quick Terminal XIB when it exists; the branding gate fails on a ghost emoji in any Swift or XIB file under macos/Sources.",
		B04,
		'grep -r "👻" --include="*.swift" --include="*.xib" ghostty/macos/Sources/',
	),
	required(
		`${PHASES}/06-copy.sh`,
		"06.shared-sources",
		/^if \[ -d "\$YEN_SHARED_SOURCES_DIR" \]; then$/,
		"Makes the compatibility aliases only when the folder exists.",
	),
	text(
		`${PHASES}/06-copy.sh`,
		"06.alias-targets",
		/^if \[ -f "\$YEN_SHARED_SOURCES_DIR\/Ghostty(?:\.ConfigTypes|PackageMeta)\.swift" \]; then$/,
		"Links the alias only when its target exists; the branding gate raises an issue for each missing alias.",
		B04,
		'[ -L "ghostty/macos/Sources/YEN/YEN.ConfigTypes.swift" ] || add_issue',
	),
	required(
		`${PHASES}/07-patches.sh`,
		"07.patch-targets",
		/^if \[ -f "\$(?:FULLSCREEN_HELPER|MSM_SWIFT|APPLE_SCRIPT_APP_DELEGATE_SWIFT|INPUT_INTENT_SWIFT|TERMINAL_CONTROLLER_SWIFT|RENDERER_GENERIC_ZIG)" \]; then$/,
		"Patches the file only when it exists.",
	),
	plain(
		VERIFY,
		"verify.app-delegate",
		/^if \[ ! -f "\$APPDELEGATE" \]; then$/,
		"fails",
		"Exits 1.",
	),
	{
		...plain(
			VERIFY,
			"verify.hooks",
			/^verify_overlay_required_hooks "\$/,
			"fails",
			"grep on an absent target fails, so the function returns 1 and the phase stops under set -e.",
		),
		evidence: "executed",
	},
	required(
		VERIFY,
		"verify.native-geometry",
		/^if \[ -d "\$APPDELEGATE_DIR" \] && \[ -d "\$MACOS_SOURCES_DIR" \]; then$/,
		"Checks the native geometry hooks only when both folders exist.",
	),
	text(
		VERIFY,
		"verify.sdef",
		/YEN\.sdef/,
		"Compares the dictionary with its overlay only when it exists; verify_overlay_renames exits 1 when the AppleScript folder exists without it.",
		PREFLIGHT,
		SDEF_GUARD,
	),
];

const BUILD_RULES: Rule[] = [
	plain(
		"scripts/10-update-ghostty.sh",
		"10.backup",
		/^if \[ -d "ghostty" \]; then$/,
		"not-a-gate",
		"Moves an existing mirror aside before the new download; absent means there is nothing to back up.",
	),
	plain(
		"scripts/10-update-ghostty.sh",
		"10.untracked-overlays",
		/ghostty\/\$rel/,
		"not-a-gate",
		"Informational: lists paired overlays the manifest does not name.",
	),
	{
		...text(
			"scripts/10-update-ghostty.sh",
			"10.buildzig-drift",
			/ghostty\/build\.zig/,
			"Compares the overlay build.zig with the downloaded one only when both exist; the release build exits 1 without ghostty/build.zig.",
			"scripts/lib/build-release-phases/02-prepare.sh",
			'if [ ! -f "ghostty/build.zig" ]; then',
		),
		evidence: "executed",
	},
	plain(
		"scripts/lib/build-release-phases/02-prepare.sh",
		"prepare.mirror",
		/^if \[ ! -[df] "ghostty/,
		"fails",
		"Exits 1.",
	),
	required(
		"scripts/lib/build-release-phases/03-overlays.sh",
		"overlays.plist-key",
		/PRE_BUILD_PLIST/,
		"Checks the Sparkle key in the source Info.plist only when it exists.",
	),
	text(
		"scripts/lib/build-release-phases/04-build.sh",
		"build.app-intents",
		/metadata_dir/,
		"Reports a missing App Intents metadata bundle, which fails only in enforce mode; the post-build gate fails on it in every mode.",
		D05,
		'[ -d "$RESOURCES/Metadata.appintents" ] || fail',
	),
	plain(
		"scripts/lib/build-release-phases/05-verify.sh",
		"verify.app",
		/^if \[ ! -d "\$BUILT_APP" \]; then$/,
		"fails",
		"Exits 1.",
	),
	text(
		"scripts/lib/build-release-phases/05-verify.sh",
		"verify.plist-key",
		/BUILT_PLIST/,
		"Checks the Sparkle key only when the built Info.plist exists; the macOS floor check that runs first reads that plist and exits 1 without it.",
		FLOOR,
		'for plist in "$contents/Info.plist"',
	),
	plain(
		"scripts/lib/finalize-build-phases/01-preflight.sh",
		"finalize.preflight",
		/^if \[ ! -[dfx] "\$/,
		"fails",
		"Exits 1.",
	),
	text(
		"scripts/lib/finalize-build-phases/03-sign.sh",
		"sign.bin-dir",
		/BIN_DIR" \]; then$/,
		"Signs the bundled tools when the folder exists; finalize preflight exits 1 without the bundled CLI in it.",
		"scripts/lib/finalize-build-phases/01-preflight.sh",
		'if [ ! -x "$BUILD_PATH/Contents/Resources/bin/yen" ]; then',
	),
	plain(
		"scripts/lib/finalize-build-phases/03-sign.sh",
		"sign.bin-entitlements",
		/BIN_ENT/,
		"not-a-gate",
		"Chooses whether a tool is signed with its own entitlements file; no bundled tool has one.",
	),
	text(
		"scripts/lib/finalize-build-phases/03-sign.sh",
		"sign.sparkle",
		/SPARKLE_FRAMEWORK/,
		"Signs Sparkle when it exists; the post-build gate fails when Sparkle.framework is missing.",
		D05,
		'fail "Sparkle.framework missing from',
	),
	text(
		"scripts/lib/finalize-build-phases/03-sign.sh",
		"sign.plugins",
		/PLUGINS_DIR/,
		"Signs the plug-ins when the folder exists; the macOS floor check, run by finalize preflight, exits 1 without the Dock plug-in.",
		FLOOR,
		'"$contents/PlugIns/DockTilePlugin.plugin/Contents/Info.plist"',
	),
	required(
		"yen-terminal/customizations/validate-environment.sh",
		"validate.zig-pin",
		/ZIG_ZON/,
		"Compares the Zig version with the pin only when build.zig.zon exists.",
	),
	plain(
		"yen-terminal/customizations/bundle-yen-resources.sh",
		"bundle.gh-removed",
		/GH_VENDOR_DIR/,
		"absence-required",
		"The retired vendor folder must be absent; its presence exits 1.",
	),
	plain(
		"yen-terminal/customizations/clear-app-cache.sh",
		"clear-cache.local-build",
		/LOCAL_BUILD|CURRENT_REPO_XCODE_BUILD_DIR/,
		"not-a-gate",
		"A developer tool: registers or clears a local build when one exists.",
	),
	text(
		"scripts/manual/26-sync-theme-catalog.sh",
		"manual.theme-catalog-read",
		/^collect_themes "\$BUNDLED_THEMES_DIR"/,
		"Reads the themes folder that the earlier check resolved; that check exits 1 when no themes folder exists.",
		"scripts/manual/26-sync-theme-catalog.sh",
		"ERROR: bundled themes directory not found",
	),
	plain(
		D05,
		"05.app-intents",
		/Metadata\.appintents/,
		"fails",
		"Calls fail, and the gate ends non-zero when any fail ran.",
	),
];

export const RELEASE_RULES: Rule[] = [
	...BRANDING_RULES,
	...RENAME_RULES,
	...PIPELINE_RULES,
	...BUILD_RULES,
];
