// The authored build-responsibility ledger (`_docs/16-rebuild.md` → Build
// responsibilities): one entry per responsibility of the reference pipeline.
// Every citation is a file and an anchor text that `duty-model.ts` resolves to
// a line on each run, so a moved or deleted step fails the generator instead
// of leaving a stale line number. Each entry claims bundle paths of the `BND`
// set by producer and path; the generator fails on a path no entry claims and
// on a path two entries claim.

import type { DutyCheck, DutyDef } from "./duty-model";

const DETECT = "scripts/05-detect-failures.sh";
const SIGN = "scripts/lib/finalize-build-phases/03-sign.sh";
const BUILD = "scripts/lib/build-release-phases/04-build.sh";
const THEMES = "scripts/lib/bundle-resource-phases/01-themes.sh";
const CLI = "scripts/lib/bundle-resource-phases/02-cli-resources.sh";
const BINS = "scripts/lib/bundle-resource-phases/03-binaries.sh";
const YAZI = "scripts/lib/bundle-resource-phases/04-yazi.sh";
const SHELL = "scripts/lib/bundle-resource-phases/05-shell-integration.sh";
const LOCALES = "scripts/lib/bundle-resource-phases/06-locales.sh";
const FLOOR = "scripts/lib/verify-macos-floor.sh";
const REQUIRED = "scripts/lib/bundle-required-resources.txt";
/** A line of the required resource list that 05-detect-failures.sh checks. */
function required(anchor: string, what: string): DutyCheck {
	return { file: REQUIRED, anchor, absent: "fails", what };
}
const ZIG_BUILD = {
	file: "scripts/lib/host-app.sh",
	anchor: "zig build -Doptimize=ReleaseFast -Dstrip=true",
};
const MIRROR = "yen-terminal/ghostty";
const TRACKED_PROJECT =
	"The tracked project compiles this from tracked files, so the generated copy and its overlay step drop out.";

export const DUTIES: DutyDef[] = [
	{
		key: "generated-tree",
		area: "pipeline",
		responsibility:
			"Assemble the generated tree: extract the engine archive, apply overlays, renames, branding and patches, and sync versions",
		steps: [
			{
				file: "scripts/lib/build-release-phases/03-overlays.sh",
				anchor: 'if bash apply-overlays.sh > "$OVERLAY_LOG" 2>&1; then',
			},
			{
				file: "scripts/lib/overlay-phases/06-copy.sh",
				anchor: "cp -Rp overlays/* ghostty/",
			},
			{
				file: "scripts/02-sync-versions.sh",
				anchor: "MARKETING_VERSION = $VERSION/g",
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/overlays" },
			{ class: "tracked", path: "scripts/lib/overlay-patch-plan.json" },
			{ class: "tracked", path: "yen-terminal/.ghostty-baseline" },
			{ class: "generated", path: `${MIRROR}/macos/YEN.xcodeproj` },
		],
		claims: [],
		no_paths_reason:
			"It writes the generated tree, not the bundle; every bundle path is claimed by the responsibility that reads the tree.",
		checks: [
			{
				file: "scripts/lib/build-release-phases/03-overlays.sh",
				anchor:
					"OVERLAY_SUMMARY=$(grep -E '^  Overlays applied \\(' \"$OVERLAY_LOG\" | tail -1 || true)",
				absent: "fails",
				what: "The build stops when the overlay run prints no summary line.",
			},
			{
				file: "scripts/04-verify-branding.sh",
				anchor: "ghostty_paths_verify",
				absent: "fails",
				what: "Fails the release when a path GHOSTTY_REQUIRED_PATHS lists is absent after the build.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"The tracked host holds the branded and patched files once; until cutover the reference pipeline keeps this step for public releases, and Phase 6 retires it.",
		depends_on_tracked_host: true,
	},
	{
		key: "app-target",
		area: "xcode-target",
		responsibility:
			"Compile and link the YEN app target into Contents/MacOS/yen",
		steps: [
			ZIG_BUILD,
			{
				file: "yen-terminal/overlays/build.zig",
				anchor: "const macos_app = try buildpkg.GhosttyXcodebuild.init(",
			},
		],
		inputs: [
			{ class: "generated", path: `${MIRROR}/macos/YEN.xcodeproj` },
			{ class: "generated", path: `${MIRROR}/macos/Sources` },
			{ class: "generated", path: `${MIRROR}/macos/YENKit.xcframework` },
			{ class: "tracked", path: "yen-terminal/overlays/macos/Sources" },
		],
		claims: [
			{
				producer: "sign:scripts/lib/finalize-build-phases/03-sign.sh",
				earlier: "xcode:YEN:Ld",
				exact: ["Contents/MacOS/yen"],
			},
			{
				producer: "xcode:bundle-structure",
				exact: ["Contents", "Contents/MacOS", "Contents/Resources"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor: 'fail "Main binary not found at Contents/MacOS/yen"',
				absent: "fails",
				what: "Fails when the executable is missing.",
			},
			{
				file: FLOOR,
				anchor: 'for binary in "$contents/MacOS/yen"',
				absent: "fails",
				what: "Reads the executable's platform and floor and exits 1 when it is unreadable.",
			},
			{
				file: "scripts/lib/build-release-phases/05-verify.sh",
				anchor: 'if [ ! -d "$BUILT_APP" ]; then',
				absent: "fails",
				what: "Stops the build when no app was produced.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason: TRACKED_PROJECT,
		depends_on_tracked_host: true,
	},
	{
		key: "test-host-unit",
		area: "xcode-target",
		responsibility:
			"Build the YENTests unit-test host and run the native lanes against it",
		steps: [
			{
				file: "scripts/native/01-macos-smoke.sh",
				anchor: 'xcodebuild "${XCODE_TEST_ARGS[@]}" build-for-testing',
			},
		],
		inputs: [
			{ class: "generated", path: `${MIRROR}/macos/Tests` },
			{ class: "tracked", path: "yen-terminal/overlays/macos/Tests" },
		],
		claims: [],
		no_paths_reason:
			"The test bundle is built for the native lanes and is not part of the release app.",
		checks: [
			{
				file: "tests/139-swift-suite-allowlist.test.ts",
				anchor:
					"every compiled Swift suite is either in a run list or a documented exclusion",
				absent: "fails",
				what: "Fails when a compiled suite is in no run list.",
			},
			{
				file: "scripts/rebuild/lib/native-lanes.ts",
				anchor: "export const LANES",
				absent: "fails",
				what: "The rebuild lane runner fails a lane that skips a recorded test identifier.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"The tracked project declares the test target and its memberships; the lane scripts then point at the tracked project.",
		depends_on_tracked_host: true,
	},
	{
		key: "test-host-ui",
		area: "xcode-target",
		responsibility:
			"Keep the YENUITests UI-test host built but disabled in the shared test plan",
		steps: [
			{
				file: "scripts/lib/overlay-phases/02-renames.sh",
				anchor: 'if [ -d "YENUITests" ]; then',
			},
		],
		inputs: [{ class: "generated", path: `${MIRROR}/macos/YENUITests` }],
		claims: [],
		no_paths_reason: "The UI-test bundle is not part of the release app.",
		checks: [
			{
				file: "scripts/lib/ghostty-paths.sh",
				anchor: '"d|ghostty/macos/YENUITests"',
				absent: "fails",
				what: "The branding gate fails the release when the UI-test folder is absent.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"The tracked project declares the UI-test target and the plan that disables it, so the rename step and its test-plan edit drop out.",
		depends_on_tracked_host: true,
	},
	{
		key: "dock-tile-plugin",
		area: "xcode-target",
		responsibility:
			"Build the DockTilePlugin bundle, copy it into Contents/PlugIns and sign it before the app",
		steps: [
			ZIG_BUILD,
			{ file: SIGN, anchor: 'for PLUGIN in "$PLUGINS_DIR"/*.plugin; do' },
		],
		inputs: [
			{
				class: "generated",
				path: `${MIRROR}/macos/Sources/Features/Custom App Icon/DockTilePlugin.swift`,
			},
			{ class: "generated", path: `${MIRROR}/macos/YEN.xcodeproj` },
		],
		claims: [
			{ producer: "xcode:YEN:Copy", under: ["Contents/PlugIns"] },
			{
				producer: "sign:scripts/lib/finalize-build-phases/03-sign.sh",
				earlier: "xcode:YEN:Copy",
				under: ["Contents/PlugIns"],
			},
			{ producer: "xcode:bundle-structure", exact: ["Contents/PlugIns"] },
		],
		checks: [
			{
				file: FLOOR,
				anchor: '"$contents/PlugIns/DockTilePlugin.plugin/Contents/Info.plist"',
				absent: "fails",
				what: "Reads the plug-in's Info.plist and exits 1 without it.",
			},
			{
				file: "scripts/lib/bundle-arch-policy.sh",
				anchor: "DockTilePlugin",
				absent: "fails",
				what: "The bundle architecture gate covers the plug-in executable.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason: TRACKED_PROJECT,
		depends_on_tracked_host: true,
	},
	{
		key: "app-intents-metadata",
		area: "xcode-target",
		responsibility:
			"Extract App Intents metadata into Contents/Resources/Metadata.appintents",
		steps: [ZIG_BUILD, { file: BUILD, anchor: "run_app_intents_log_gate() {" }],
		inputs: [
			{
				class: "generated",
				path: `${MIRROR}/macos/Sources/Features/App Intents`,
			},
			{
				class: "tracked",
				path: "yen-terminal/overlays/macos/Sources/Features/App Intents",
			},
		],
		claims: [
			{
				producer: "xcode:YEN:ExtractAppIntentsMetadata",
				exact: ["Contents/Resources/Metadata.appintents"],
				under: ["Contents/Resources/Metadata.appintents"],
			},
		],
		checks: [
			{
				file: BUILD,
				anchor:
					'findings=$(append_finding "$findings" "App Intents metadata bundle missing: $metadata_dir")',
				absent: "reports",
				what: "Reports the missing bundle and fails only when YEN_APP_INTENTS_GATE_MODE=enforce; the default is report.",
			},
			{
				file: DETECT,
				anchor: '[ -d "$RESOURCES/Metadata.appintents" ] || fail',
				absent: "fails",
				what: "The post-build gate fails without the metadata folder in every mode.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"Xcode extracts the metadata from the intents the tracked target compiles; the gates repoint to the tracked product.",
		depends_on_tracked_host: true,
	},
	{
		key: "applescript-dictionary",
		area: "xcode-target",
		responsibility:
			"Ship the AppleScript dictionary as Contents/Resources/YEN.sdef",
		steps: [
			{
				file: "scripts/lib/overlay-phases/02-renames.sh",
				anchor: '[ -f "Ghostty.sdef" ] && mv Ghostty.sdef YEN.sdef',
			},
			{
				file: "scripts/lib/overlay-phases/06-copy.sh",
				anchor: "cp -Rp overlays/* ghostty/",
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/overlays/macos/YEN.sdef" },
			{ class: "generated", path: `${MIRROR}/macos/YEN.sdef` },
		],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				exact: ["Contents/Resources/YEN.sdef"],
			},
		],
		checks: [
			{
				file: "scripts/04-verify-branding.sh",
				anchor: 'cmp -s "$APPLE_SCRIPT_OVERLAY_SDEF" "$APPLE_SCRIPT_SDEF"',
				absent: "fails",
				what: "Compares the overlay with the generated copy, not with the bundled file.",
			},
			{
				file: "scripts/manual/16-verify-applescript-if-needed.sh",
				anchor: "YEN.sdef",
				absent: "fails",
				what: "The AppleScript verifier runs only when a tripwire path changed since its last stamp.",
			},
			required(
				"applescript     file Contents/Resources/YEN.sdef",
				"The release gate fails when the bundle has no YEN.sdef.",
			),
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The tracked target copies the tracked YEN.sdef directly; the branding gate's comparison of two copies becomes unnecessary.",
		depends_on_tracked_host: true,
	},
	{
		key: "interface-nibs",
		area: "xcode-target",
		responsibility: "Compile the menu and window xib files into nibs",
		steps: [ZIG_BUILD],
		inputs: [
			{ class: "generated", path: `${MIRROR}/macos/Sources/App/MainMenu.xib` },
		],
		claims: [
			{ producer: "xcode:YEN:CompileXIB", under: ["Contents/Resources"] },
		],
		checks: [
			required(
				"interface-nibs  file Contents/Resources/MainMenu.nib",
				"The release gate fails when any of the 10 nibs the list names is missing.",
			),
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason: TRACKED_PROJECT,
		depends_on_tracked_host: true,
	},
	{
		key: "icons-asset-catalogs",
		area: "resources",
		responsibility:
			"Produce the asset catalog, the app icon file and the menu mark",
		steps: [
			{
				file: "scripts/lib/overlay-phases/04-icons.sh",
				anchor: "cp customizations/icons/Yen.icns ghostty/macos/Yen.icns",
			},
			{
				file: THEMES,
				anchor:
					'cp -f "$YEN_TERMINAL_DIR/ghostty/macos/Yen.icns" "$APP_PATH/Contents/Resources/YEN.icns"',
			},
			{
				file: CLI,
				anchor:
					'cp "$CUSTOMIZATIONS_DIR/icons/YENMenuMark.svg" "$APP_PATH/Contents/Resources/"',
			},
			ZIG_BUILD,
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/customizations/icons" },
			{ class: "generated", path: `${MIRROR}/macos/Assets.xcassets` },
			{ class: "generated", path: `${MIRROR}/macos/Yen.icns` },
			{ class: "generated", path: `${MIRROR}/images` },
		],
		claims: [
			{
				producer: "xcode:YEN:LinkAssetCatalog",
				exact: ["Contents/Resources/Assets.car"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/01-themes.sh",
				exact: ["Contents/Resources/YEN.icns"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/02-cli-resources.sh",
				exact: ["Contents/Resources/YENMenuMark.svg"],
			},
		],
		checks: [
			{
				file: THEMES,
				anchor:
					'cp -f "$YEN_TERMINAL_DIR/ghostty/macos/Yen.icns" "$APP_PATH/Contents/Resources/YEN.icns"',
				absent: "fails",
				what: "The copy runs under set -e, so a missing icon file stops the bundle step.",
			},
			required(
				"icons           file Contents/Resources/Assets.car",
				"The release gate fails when the bundle has no Assets.car.",
			),
			required(
				"icons           file Contents/Resources/YENMenuMark.svg",
				"The release gate fails when the bundle has no menu mark.",
			),
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The tracked target reads the tracked icon sources and its own asset catalog; the copy into the generated tree drops out.",
		depends_on_tracked_host: true,
	},
	{
		key: "info-plist-version",
		area: "identity",
		responsibility:
			"Generate Info.plist, write the bundle identity and keys, and sync the version and commit",
		steps: [
			{
				file: "scripts/lib/overlay-phases/03-project.sh",
				anchor: 'plist_upsert "$INFO_PLIST" "SUFeedURL" "string"',
			},
			{
				file: "scripts/02-sync-versions.sh",
				anchor: "MARKETING_VERSION = $VERSION/g",
			},
			{
				file: CLI,
				anchor: '/usr/libexec/PlistBuddy -c "Set :YENCommit $COMMIT"',
			},
		],
		inputs: [
			{ class: "tracked", path: "public/stable/version.json" },
			{ class: "generated", path: `${MIRROR}/macos/YEN-Info.plist` },
		],
		claims: [
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/02-cli-resources.sh",
				exact: ["Contents/Info.plist"],
			},
			{
				producer: "xcode:YEN:ProcessInfoPlistFile",
				exact: ["Contents/PkgInfo"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor:
					'fail "Bundle ID incorrect: $BUNDLE_ID (expected com.yenchat.yen)"',
				absent: "fails",
				what: "Fails on a wrong bundle identifier.",
			},
			{
				file: DETECT,
				anchor: 'fail "Version mismatch: $PLIST_VERSION vs $VERSION"',
				absent: "fails",
				what: "Fails when the bundle version differs from version.json.",
			},
			{
				file: FLOOR,
				anchor: 'for plist in "$contents/Info.plist"',
				absent: "fails",
				what: "Exits 1 when Info.plist is missing or its floor is wrong.",
			},
			required(
				"info-plist      file Contents/PkgInfo",
				"The release gate fails when the bundle has no PkgInfo.",
			),
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"The tracked project holds one Info.plist and reads the version from version.json at build time, so the sed edits and the post-build PlistBuddy writes drop out.",
		depends_on_tracked_host: true,
	},
	{
		key: "entitlements",
		area: "signing",
		responsibility: "Choose the entitlements of each signed target",
		steps: [
			{
				file: "scripts/lib/overlay-phases/02-renames.sh",
				anchor:
					'[ -f "Ghostty.entitlements" ] && mv Ghostty.entitlements YEN.entitlements',
			},
			{
				file: SIGN,
				anchor: 'if ! sign_with_retry "$BUILD_PATH" "$ENTITLEMENTS_PATH"; then',
			},
		],
		inputs: [
			{ class: "generated", path: `${MIRROR}/macos/YEN.entitlements` },
			{
				class: "generated",
				path: `${MIRROR}/macos/YENReleaseLocal.entitlements`,
			},
			{ class: "generated", path: `${MIRROR}/macos/YENDebug.entitlements` },
		],
		claims: [],
		no_paths_reason:
			"Entitlements are embedded in the code signature of Contents/MacOS/yen, which the app target and the signing step claim.",
		checks: [
			{
				file: "scripts/lib/finalize-build-phases/01-preflight.sh",
				anchor: 'if [ ! -f "$ENTITLEMENTS_PATH" ]; then',
				absent: "fails",
				what: "Finalize stops without the entitlements file.",
			},
			{
				file: SIGN,
				anchor: 'grep -q "com.apple.security.device.audio-input"',
				absent: "fails",
				what: "Fails when the signed app lacks a required entitlement.",
			},
			{
				file: DETECT,
				anchor: 'fail "Missing audio-input entitlement"',
				absent: "fails",
				what: "The post-build gate repeats the audio-input check.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The signing step keeps its order and reads the tracked project's entitlements file instead of the renamed upstream copy.",
		depends_on_tracked_host: true,
	},
	{
		key: "engine-library",
		area: "engine",
		responsibility:
			"Build the engine library and the YENKit framework the app links",
		steps: [ZIG_BUILD],
		inputs: [
			{ class: "generated", path: `${MIRROR}/src` },
			{ class: "generated", path: `${MIRROR}/build.zig` },
			{ class: "tracked", path: "yen-terminal/overlays/build.zig" },
		],
		claims: [],
		no_paths_reason:
			"The library is linked statically into Contents/MacOS/yen.",
		checks: [
			{
				file: "scripts/lib/build-release-phases/02-prepare.sh",
				anchor: 'if [ ! -f "ghostty/build.zig" ]; then',
				absent: "fails",
				what: "The build stops without the engine sources.",
			},
			{
				file: "tests/123-release-script-hardening.test.ts",
				anchor: "the release build compiles the engine for one architecture",
				absent: "fails",
				what: "Fails when the build line loses its single-architecture flag.",
			},
		],
		in_generated_tree: true,
		proposal: "keep",
		proposal_reason:
			"Phase 3 links the exact reference engine; the tracked project consumes the same framework until a direct backend replaces it with the pinned library.",
		depends_on_tracked_host: true,
	},
	{
		key: "shaders",
		area: "engine",
		responsibility: "Compile the renderer shaders",
		steps: [ZIG_BUILD],
		inputs: [{ class: "generated", path: `${MIRROR}/src/renderer/shaders` }],
		claims: [],
		no_paths_reason:
			"The engine build compiles the shaders into a metallib that the library embeds, so no bundle path holds them and no path gate applies.",
		checks: [
			{
				file: BUILD,
				anchor:
					'echo "  ERROR: zig build failed (attempt $attempt/$max_attempts',
				absent: "fails",
				what: "A shader that does not compile fails zig build, and the build phase stops on its exit code.",
			},
		],
		findings: [
			"The build proves the shaders compile, not that the renderer loads them; only a launched app shows that.",
		],
		in_generated_tree: true,
		proposal: "keep",
		proposal_reason:
			"They stay inside the engine artifact the tracked project links.",
		depends_on_tracked_host: false,
	},
	{
		key: "fonts",
		area: "engine",
		responsibility: "Embed the built-in fonts",
		steps: [ZIG_BUILD],
		inputs: [{ class: "generated", path: `${MIRROR}/src/font/res` }],
		claims: [],
		no_paths_reason:
			"The engine build embeds the fonts in the library, so no bundle path holds them.",
		checks: [
			{
				file: "tests/171-third-party-notices.test.ts",
				anchor:
					"every third-party file in the engine's resource tree has a license, pinned to its digest",
				absent: "fails",
				what: "Fails when an embedded font has no pinned license; it does not check that the font is in the binary.",
			},
		],
		in_generated_tree: true,
		proposal: "keep",
		proposal_reason:
			"They stay inside the engine artifact the tracked project links.",
		depends_on_tracked_host: false,
	},
	{
		key: "sparkle-framework",
		area: "sparkle",
		responsibility:
			"Embed Sparkle.framework with its helpers, XPC services and nested signatures",
		steps: [
			ZIG_BUILD,
			{
				file: SIGN,
				anchor:
					'SPARKLE_FRAMEWORK="$BUILD_PATH/Contents/Frameworks/Sparkle.framework"',
			},
		],
		inputs: [
			{
				class: "generated",
				path: `${MIRROR}/macos/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`,
			},
			{ class: "tracked", path: "tools/sparkle" },
		],
		claims: [
			{ producer: "xcode:YEN:Copy", under: ["Contents/Frameworks"] },
			{
				producer: "sign:scripts/lib/finalize-build-phases/03-sign.sh",
				earlier: "xcode:YEN:Copy",
				under: ["Contents/Frameworks"],
			},
			{ producer: "xcode:bundle-structure", exact: ["Contents/Frameworks"] },
		],
		checks: [
			{
				file: DETECT,
				anchor:
					'fail "Sparkle.framework missing from $BUILT_APP/Contents/Frameworks"',
				absent: "fails",
				what: "Fails when the framework is missing.",
			},
			{
				file: "scripts/lib/sparkle-runtime-floor.sh",
				anchor: "assert_sparkle_runtime_floor() {",
				absent: "fails",
				what: "Fails when the project's Sparkle package requirement is below the runtime floor or the project file is missing.",
			},
		],
		in_generated_tree: true,
		proposal: "replace",
		proposal_reason:
			"The tracked project declares the Sparkle package at the same resolved version; the signing order stays.",
		depends_on_tracked_host: true,
	},
	{
		key: "sparkle-update-feed",
		area: "sparkle",
		responsibility:
			"Write and sign the update feed: appcast, deltas, version.json and version.sig, against SUPublicEDKey",
		steps: [
			{
				file: "scripts/lib/overlay-phases/03-project.sh",
				anchor: "Update Sparkle public key to YEN's key",
			},
			{
				file: "scripts/lib/finalize-build-phases/05-metadata.sh",
				anchor:
					'VERSION_SIGN_OUTPUT=$("$SPARKLE_SIGN_TOOL" "$VERSION_JSON" 2>&1)',
			},
			{
				file: "scripts/lib/finalize-build-phases/07-appcast.sh",
				anchor: 'APPCAST_OUTPUT=$("$SCRIPT_DIR/generate-appcast.sh" 2>&1)',
			},
		],
		inputs: [
			{ class: "tracked", path: "tools/sparkle/bin/sign_update" },
			{ class: "tracked", path: "tools/sparkle/bin/generate_keys" },
			{
				class: "keychain",
				path: "Sparkle EdDSA private key (login keychain item, name only)",
			},
			{ class: "tracked", path: "public/stable/version.json" },
		],
		claims: [],
		no_paths_reason:
			"It writes the release metadata under public/stable/, outside the bundle; the key reaches the bundle through Info.plist.",
		checks: [
			{
				file: "scripts/lib/build-release-phases/03-overlays.sh",
				anchor:
					'if [ -f "$PRE_BUILD_PLIST" ] && [ -n "$EXPECTED_SUPUBLIC_EDKEY" ]; then',
				absent: "passes",
				what: "Compares the key only when the plist exists and the key tool printed a key.",
			},
			{
				file: DETECT,
				anchor:
					'fail "Appcast EdDSA signature does not verify against $RELEASE_DMG"',
				absent: "fails",
				what: "Verifies the appcast signature against the DMG.",
			},
			{
				file: DETECT,
				anchor:
					'fail "version.json signature verification failed against SUPublicEDKey"',
				absent: "fails",
				what: "Verifies version.sig against the bundled key.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The feed steps stay; the public key moves from a sed edit of the upstream plist to the tracked Info.plist.",
		depends_on_tracked_host: true,
	},
	{
		key: "code-signing",
		area: "signing",
		responsibility:
			"Sign nested code in order: bundled tools, Sparkle helpers and framework, plug-ins, then the app with hardened runtime and timestamp",
		steps: [
			{ file: SIGN, anchor: 'BIN_DIR="$BUILD_PATH/Contents/Resources/bin"' },
			{
				file: SIGN,
				anchor: 'if ! sign_with_retry "$BUILD_PATH" "$ENTITLEMENTS_PATH"; then',
			},
		],
		inputs: [
			{ class: "tracked", path: "scripts/lib/signing-constants.sh" },
			{
				class: "keychain",
				path: "Developer ID Application identity (keychain item, name only)",
			},
		],
		claims: [
			{
				producer: "sign:scripts/lib/finalize-build-phases/03-sign.sh",
				earlier: "xcode:YEN:CodeSign",
			},
			{ producer: "xcode:YEN:CodeSign" },
		],
		checks: [
			{
				file: SIGN,
				anchor:
					'if ! VERIFY_OUTPUT=$(codesign --verify --deep --strict "$BUILD_PATH" 2>&1); then',
				absent: "fails",
				what: "Fails when the signed app does not verify.",
			},
			{
				file: DETECT,
				anchor: 'fail "Hardened runtime not enabled"',
				absent: "fails",
				what: "Fails without hardened runtime.",
			},
			{
				file: DETECT,
				anchor:
					'fail "Unexpected Mach-O binary not in REQUIRED_APP_BINS: $extra_name"',
				absent: "fails",
				what: "Fails on a Mach-O file the inventory does not list.",
			},
			{
				file: "tests/153-release-phase-fixtures.test.ts",
				anchor: "signing fails immediately for non-timestamp errors",
				absent: "fails",
				what: "Proves the retry stops on a real signing error.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The order and the checks stay; BUILD_PATH and ENTITLEMENTS_PATH point at the tracked host's product and entitlements.",
		depends_on_tracked_host: true,
	},
	{
		key: "shell-integration",
		area: "resources",
		responsibility:
			"Install the engine's shell scripts for this brand with YEN's addenda, and rename the upstream integrations",
		steps: [
			ZIG_BUILD,
			{
				file: SHELL,
				anchor: "install_shell_integration \\",
			},
		],
		inputs: [
			{
				class: "tracked",
				path: "yen-terminal/customizations/shell-integration",
			},
			{ class: "generated", path: `${MIRROR}/src/shell-integration` },
		],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				under: ["Contents/Resources/yen/shell-integration"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/05-shell-integration.sh",
				under: ["Contents/Resources/yen/shell-integration"],
			},
		],
		checks: [
			{
				file: SHELL,
				anchor:
					'"$APP_PATH/Contents/Resources/yen/shell-integration" || exit 1',
				absent: "fails",
				what: "The bundle step stops without an engine script or an addendum.",
			},
			{
				file: DETECT,
				anchor: '[ -n "$shell_issue" ] && fail "$shell_issue"',
				absent: "fails",
				what: "Fails on a missing or changed integration file.",
			},
			{
				file: "scripts/lib/shell-integration-files.sh",
				anchor: "upstream-named shell integration file still bundled",
				absent: "absence-required",
				what: "Requires the upstream file to be absent.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The upstream integrations come from the inherited-file manifest instead of the engine's install folder; the YEN files keep their tracked path.",
		depends_on_tracked_host: true,
	},
	{
		key: "terminfo",
		area: "resources",
		responsibility: "Compile and install the terminfo entries",
		steps: [ZIG_BUILD],
		inputs: [{ class: "generated", path: `${MIRROR}/src/terminfo` }],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				under: ["Contents/Resources/terminfo"],
			},
		],
		checks: [
			required(
				"terminfo        file Contents/Resources/terminfo/78/xterm-yen",
				"The release gate fails when either compiled terminfo entry is missing.",
			),
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The engine artifact keeps producing the compiled entries; the tracked target copies them from that artifact's install folder.",
		depends_on_tracked_host: true,
	},
	{
		key: "locales",
		area: "resources",
		responsibility:
			"Install the gettext catalogs and rebrand each compiled catalog",
		steps: [
			ZIG_BUILD,
			{
				file: LOCALES,
				anchor: "-e 's/com\\.mitchellh\\.ghostty/com.yenchat.yen/g' \\",
			},
		],
		inputs: [{ class: "generated", path: `${MIRROR}/po` }],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				under: ["Contents/Resources/locale"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/06-locales.sh",
				under: ["Contents/Resources/locale"],
			},
		],
		checks: [
			{
				file: LOCALES,
				anchor: 'if [ "$LOCALE_CATALOG_COUNT" -eq 0 ]; then',
				absent: "fails",
				what: "The bundle step stops when it rebrands no catalog.",
			},
			{
				file: "scripts/13-scan-artifact-fingerprints.sh",
				anchor: 'if [ ! -d "$locale_root" ]; then',
				absent: "fails",
				what: "The fingerprint scan records a locale:missing finding for an app bundle with no locale folder or no catalog, and exits 2 in enforce mode.",
			},
			required(
				"locales         dir  Contents/Resources/locale 34",
				"The release gate fails when the locale folder holds fewer than 34 files.",
			),
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The catalogs come from the inherited po files; the rebrand step reads the tracked host's product.",
		depends_on_tracked_host: true,
	},
	{
		key: "themes",
		area: "resources",
		responsibility:
			"Bundle every upstream theme, the curated copies and the curated manifest and tags",
		steps: [
			ZIG_BUILD,
			{
				file: THEMES,
				anchor: 'normalize_theme_copy_manifest "$CURATED_THEME_COPY_PLAN_FILE"',
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/customizations/themes" },
			{
				class: "tracked",
				path: "yen-terminal/customizations/theme-curated-manifest.txt",
			},
			{ class: "generated", path: `${MIRROR}/zig-out/share/yen/themes` },
		],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				under: ["Contents/Resources/yen/themes"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/01-themes.sh",
				under: ["Contents/Resources/yen"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor:
					'fail "Bundled themes do not match their sources: $THEME_CHECK"',
				absent: "fails",
				what: "Fails when the bundle lacks a theme of either source, holds another file, or changes a theme outside the curated set.",
			},
			{
				file: "tests/153-release-phase-fixtures.test.ts",
				anchor:
					"theme branding gate checks the phase and rejects wrong or missing destinations",
				absent: "fails",
				what: "Proves the phase rejects a missing destination.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"Bundled upstream themes come from the engine artifact's install folder; the curated YEN themes keep their tracked path.",
		depends_on_tracked_host: true,
	},
	{
		key: "engine-share-resources",
		area: "resources",
		responsibility:
			"Install the engine's shell completions, editor syntax files and man folder",
		steps: [ZIG_BUILD],
		inputs: [{ class: "generated", path: `${MIRROR}/zig-out/share` }],
		claims: [
			{
				producer: "xcode:YEN:CpResource",
				exact: ["Contents/Resources/yen"],
				under: [
					"Contents/Resources/bash-completion",
					"Contents/Resources/bat",
					"Contents/Resources/fish",
					"Contents/Resources/man",
					"Contents/Resources/nvim",
					"Contents/Resources/vim",
					"Contents/Resources/zsh",
				],
			},
		],
		checks: [
			required(
				"engine-share    file Contents/Resources/vim/vimfiles/syntax/yen.vim",
				"The release gate fails when any completion or editor syntax file the list names is missing.",
			),
			required(
				"engine-share    dir  Contents/Resources/man 1",
				"The release gate fails when the man folder is missing or empty.",
			),
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The tracked target copies the same folders from the engine artifact's install folder.",
		depends_on_tracked_host: true,
	},
	{
		key: "cli-resources",
		area: "cli",
		responsibility:
			"Bundle the yen CLI, its commands, libraries, fixtures and the welcome banner's version.json",
		steps: [
			{
				file: CLI,
				anchor:
					'cp -Rp "$YEN_CLI_DIR/commands" "$APP_PATH/Contents/Resources/"',
			},
			{
				file: BINS,
				anchor:
					'cp -pf "$YEN_CLI_DIR/bin/yen" "$APP_PATH/Contents/Resources/bin/"',
			},
			{
				file: SHELL,
				anchor:
					'cp -f "$VERSION_JSON" "$APP_PATH/Contents/Resources/yen/version.json"',
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-cli/commands" },
			{ class: "tracked", path: "yen-cli/lib" },
			{ class: "tracked", path: "yen-cli/bin/yen" },
			{ class: "tracked", path: "public/stable/version.json" },
		],
		claims: [
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/02-cli-resources.sh",
				under: [
					"Contents/Resources/commands",
					"Contents/Resources/lib",
					"Contents/Resources/fixtures",
				],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/03-binaries.sh",
				exact: ["Contents/Resources/bin/yen"],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/05-shell-integration.sh",
				exact: ["Contents/Resources/yen/version.json"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor: 'fail "CLI not bundled"',
				absent: "fails",
				what: "Fails without the CLI.",
			},
			{
				file: "scripts/lib/finalize-build-phases/01-preflight.sh",
				anchor: 'if [ ! -x "$BUILD_PATH/Contents/Resources/bin/yen" ]; then',
				absent: "fails",
				what: "Finalize stops without the CLI.",
			},
			{
				file: "scripts/13-scan-artifact-fingerprints.sh",
				anchor: "bundled shell CLI",
				absent: "fails",
				what: "The fingerprint scan covers the CLI.",
			},
			required(
				"cli-resources   dir  Contents/Resources/lib 8",
				"The release gate fails when the CLI library folder holds fewer than 8 files.",
			),
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason:
			"Its inputs are tracked outside the generated tree; only the app path it writes into changes.",
		depends_on_tracked_host: true,
	},
	{
		key: "bundled-tools",
		area: "cli",
		responsibility:
			"Bundle the vendored tools (yazi, ya, fd, rg, lazygit, zmx, btop, fastfetch) and the lazygit config",
		steps: [
			{ file: BINS, anchor: 'bundle_vendor_bin "$ZMX_VENDOR_DIR" "zmx" "zmx"' },
			{
				file: SHELL,
				anchor: 'cp -f "$LAZYGIT_CONFIG_SRC" "$LAZYGIT_CONFIG_DEST"',
			},
		],
		inputs: [
			{ class: "vendored", path: "yen-terminal/customizations/vendor/zmx/zmx" },
			{
				class: "vendored",
				path: "yen-terminal/customizations/vendor/yazi/yazi",
			},
			{
				class: "tracked",
				path: "yen-terminal/customizations/lazygit/config.yml",
			},
		],
		claims: [
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/03-binaries.sh",
				exact: ["Contents/Resources/bin"],
				under: [],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/03-binaries.sh",
				exact: [
					"Contents/Resources/bin/btop",
					"Contents/Resources/bin/fastfetch",
					"Contents/Resources/bin/fd",
					"Contents/Resources/bin/lazygit",
					"Contents/Resources/bin/rg",
					"Contents/Resources/bin/ya",
					"Contents/Resources/bin/yazi",
					"Contents/Resources/bin/zmx",
				],
			},
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/05-shell-integration.sh",
				under: ["Contents/Resources/yen/lazygit"],
			},
		],
		checks: [
			{
				file: "scripts/lib/build-release-phases/01-preflight.sh",
				anchor: 'bash "$REPO_ROOT/scripts/14-vendor.sh" --check',
				absent: "fails",
				what: "The vendor check fails on a missing or drifted tool before the build.",
			},
			{
				file: DETECT,
				anchor: 'fail "zmx binary not bundled"',
				absent: "fails",
				what: "Fails on a missing tool.",
			},
			{
				file: DETECT,
				anchor: 'fail "Bundle Mach-O architecture check failed"',
				absent: "fails",
				what: "The arm64-only gate covers every tool.",
			},
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason:
			"Both pipelines read the same vendored paths; only the app path changes.",
		depends_on_tracked_host: true,
	},
	{
		key: "thumbnailers",
		area: "cli",
		responsibility: "Build and bundle the video, PDF and SVG thumbnailers",
		steps: [{ file: BINS, anchor: "build_and_bundle_thumb yen-vidthumb" }],
		inputs: [
			{ class: "tracked", path: "yen-vidthumb" },
			{ class: "tracked", path: "yen-pdfthumb" },
			{ class: "tracked", path: "yen-svgthumb" },
		],
		claims: [
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/03-binaries.sh",
				exact: [
					"Contents/Resources/bin/yen-pdfthumb",
					"Contents/Resources/bin/yen-svgthumb",
					"Contents/Resources/bin/yen-vidthumb",
				],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor: 'fail "yen-vidthumb binary not bundled"',
				absent: "fails",
				what: "Fails on a missing thumbnailer.",
			},
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason:
			"The thumbnailers build from tracked folders; a tracked target may build them later, but nothing requires it.",
		depends_on_tracked_host: false,
	},
	{
		key: "file-browser",
		area: "cli",
		responsibility:
			"Bundle the file-browser wrappers and the yazi configuration, plugins and flavors",
		steps: [
			{
				file: YAZI,
				anchor: 'cp -Rp "$YAZI_CONFIG_DIR" "$APP_PATH/Contents/Resources/"',
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/customizations/yazi-config" },
			{ class: "tracked", path: "yen-terminal/customizations/bin" },
		],
		claims: [
			{
				producer: "bundle-phase:scripts/lib/bundle-resource-phases/04-yazi.sh",
				under: ["Contents/Resources/bin", "Contents/Resources/yazi-config"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor: 'fail "Yazi config not bundled"',
				absent: "fails",
				what: "Fails without the yazi config.",
			},
			{
				file: DETECT,
				anchor: 'fail "Browse wrapper not bundled"',
				absent: "fails",
				what: "Fails without the browse wrapper.",
			},
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason: "Its inputs are tracked outside the generated tree.",
		depends_on_tracked_host: false,
	},
	{
		key: "notices",
		area: "legal",
		responsibility: "Bundle every third-party license notice",
		steps: [
			{
				file: CLI,
				anchor:
					'cp "$CUSTOMIZATIONS_DIR/notices/"*.txt "$APP_PATH/Contents/Resources/Notices/"',
			},
		],
		inputs: [{ class: "tracked", path: "yen-terminal/customizations/notices" }],
		claims: [
			{
				producer:
					"bundle-phase:scripts/lib/bundle-resource-phases/02-cli-resources.sh",
				under: ["Contents/Resources/Notices"],
			},
		],
		checks: [
			{
				file: DETECT,
				anchor: '[ -n "$notice_issue" ] && fail "$notice_issue"',
				absent: "fails",
				what: "Fails when a tracked notice is not in the app byte for byte.",
			},
			{
				file: "tests/171-third-party-notices.test.ts",
				anchor:
					"the bundle check requires every tracked notice in the app, byte for byte",
				absent: "fails",
				what: "Proves the bundle check.",
			},
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason: "Both pipelines read the tracked notices.",
		depends_on_tracked_host: false,
	},
	{
		key: "dmg",
		area: "distribution",
		responsibility:
			"Stage, lay out and compress the release DMG, then upload it with its checksum",
		steps: [
			{
				file: "scripts/lib/finalize-build-phases/04-dmg.sh",
				anchor: 'cp -R "$BUILD_PATH" "$STAGING_DIR/YEN.app"',
			},
			{
				file: "scripts/lib/finalize-build-phases/06-upload.sh",
				anchor:
					'if ! upload_github_release_asset_retry "DMG" "$DMG_PATH" "$RELEASE_TAG"; then',
			},
		],
		inputs: [
			{ class: "tracked", path: "yen-terminal/customizations/dmg-resources" },
		],
		claims: [],
		no_paths_reason: "The DMG wraps the bundle and writes no path inside it.",
		checks: [
			{
				file: DETECT,
				anchor: 'fail "DMG checksum mismatch"',
				absent: "fails",
				what: "Fails on a checksum mismatch.",
			},
			{
				file: DETECT,
				anchor:
					'fail "DMG layout gate script missing or not executable: scripts/manual/14-verify-dmg-layout.sh"',
				absent: "fails",
				what: "The layout gate cannot be skipped by deleting its script.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"The step stays; BUILD_PATH points at the tracked host's signed product.",
		depends_on_tracked_host: true,
	},
	{
		key: "notarization",
		area: "distribution",
		responsibility: "Notarize the DMG and staple the ticket",
		steps: [
			{
				file: "scripts/lib/finalize-build-phases/04-dmg.sh",
				anchor: 'NOTARIZE_DMG_OUTPUT=$(xcrun notarytool submit "$DMG_PATH"',
			},
			{
				file: "scripts/lib/finalize-build-phases/04-dmg.sh",
				anchor:
					'if ! STAPLE_OUTPUT=$(xcrun stapler staple "$DMG_PATH" 2>&1); then',
			},
		],
		inputs: [
			{ class: "keychain", path: "notarytool keychain profile (name only)" },
		],
		claims: [],
		no_paths_reason: "The ticket is stapled to the DMG, not to a bundle path.",
		checks: [
			{
				file: DETECT,
				anchor: 'fail "DMG stapler validate failed:',
				absent: "fails",
				what: "Fails when the stapled ticket does not validate.",
			},
		],
		in_generated_tree: false,
		proposal: "keep",
		proposal_reason: "It acts on the DMG and needs no change.",
		depends_on_tracked_host: false,
	},
	{
		key: "fingerprint-gate",
		area: "gates",
		responsibility:
			"Scan the built bundle for upstream fingerprints and secret values",
		steps: [{ file: DETECT, anchor: "run_fingerprint_gate() {" }],
		inputs: [
			{ class: "tracked", path: "scripts/lib/fingerprint-allowlist.txt" },
		],
		claims: [],
		no_paths_reason: "A gate writes no bundle path.",
		checks: [
			{
				file: "scripts/13-scan-artifact-fingerprints.sh",
				anchor: 'if [ "$SCANNED_PAYLOADS" -eq 0 ]; then',
				absent: "fails",
				what: "Fails on an empty scan set.",
			},
			{
				file: "tests/46-artifact-fingerprint-gate.test.ts",
				anchor: "enforce mode fails when residual fingerprint signals exist",
				absent: "fails",
				what: "Proves the gate fails on a residue.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"DEFAULT_APP_PATH names the generated product; it must name the tracked host's product.",
		depends_on_tracked_host: true,
	},
	{
		key: "arch-gate",
		area: "gates",
		responsibility:
			"Require every bundled Mach-O file to be arm64-only, except Sparkle's universal files",
		steps: [
			{
				file: DETECT,
				anchor:
					'if ! BUNDLE_ARCH_OUT=$(verify_bundle_arm64_only "$BUILT_APP" 2>&1); then',
			},
		],
		inputs: [{ class: "tracked", path: "scripts/lib/bundle-arch-policy.sh" }],
		claims: [],
		no_paths_reason: "A gate writes no bundle path.",
		checks: [
			{
				file: "tests/123-release-script-hardening.test.ts",
				anchor:
					"the release gate runs the bundle architecture check and fails on it",
				absent: "fails",
				what: "Proves the gate fails on a universal file.",
			},
		],
		in_generated_tree: true,
		proposal: "repoint",
		proposal_reason:
			"BUILT_APP names the generated product; it must name the tracked host's product.",
		depends_on_tracked_host: true,
	},
];

/** Responsibilities the plan names; each must have a row (`_docs/todos.md`, Phase 3). */
export const REQUIRED_KEYS = [
	"app-target",
	"test-host-unit",
	"test-host-ui",
	"dock-tile-plugin",
	"app-intents-metadata",
	"applescript-dictionary",
	"sparkle-framework",
	"sparkle-update-feed",
	"code-signing",
	"entitlements",
	"info-plist-version",
	"shell-integration",
	"terminfo",
	"locales",
	"fonts",
	"themes",
	"shaders",
	"cli-resources",
	"bundled-tools",
	"notices",
	"icons-asset-catalogs",
	"dmg",
	"notarization",
	"fingerprint-gate",
	"arch-gate",
];

/** What the tracked host does for one responsibility, and the check that fails when it stops. */
export interface HostTransfer {
	/** `host` when the host build produces it; `release-only` when it stays with the release scripts. */
	status: "host" | "release-only";
	does: string;
	check: string;
}

const BUNDLE_PHASE =
	"The host's last app phase, Bundle YEN resources, runs the unchanged bundle driver through a view of declared tracked inputs";
const COMPARE =
	"57-host-bundle.ts --check compares each of these paths in the host and reference bundles and fails on an unrecorded difference";

/** The tracked host's side of each responsibility (`_docs/16-rebuild.md` → Tracked host → Bundle). */
export const HOST_TRANSFER: Record<string, HostTransfer> = {
	"generated-tree": {
		status: "host",
		does: "No generated tree: yen-app/ holds the inherited and patched copies, and the project compiles overlays and customizations from their tracked paths.",
		check:
			"53-tracked-host.ts --check fails on a copy that differs from its pin, a derivation that no longer applies, or a file at two paths.",
	},
	"app-target": {
		status: "host",
		does: "The rendered YEN target compiles the admitted sources and links the pinned engine artifact.",
		check:
			"54-tracked-build.ts fails when a target's compiled list differs from the plan, and 56-tracked-ledger.ts --check compares the lists and linked libraries with the reference build.",
	},
	"test-host-unit": {
		status: "host",
		does: "The rendered YENTests target builds with build-for-testing in Debug.",
		check:
			"54-tracked-build.ts records a receipt per admission step; tests/212 fails on a failing receipt.",
	},
	"test-host-ui": {
		status: "host",
		does: "The rendered YENUITests target builds with build-for-testing; the shared test plan keeps it disabled.",
		check:
			"54-tracked-build.ts records a receipt per admission step; tests/212 fails on a failing receipt.",
	},
	"dock-tile-plugin": {
		status: "host",
		does: "The rendered DockTilePlugin target builds, and the Copy DockTilePlugin phase puts it in Contents/PlugIns before the app is signed.",
		check: COMPARE,
	},
	"app-intents-metadata": {
		status: "host",
		does: "Xcode's App Intents extraction runs on the YEN target.",
		check: `${COMPARE}, comparing the metadata as JSON without list order.`,
	},
	"applescript-dictionary": {
		status: "host",
		does: "The Resources phase copies yen-terminal/overlays/macos/YEN.sdef.",
		check: COMPARE,
	},
	"interface-nibs": {
		status: "host",
		does: "The synchronized source groups compile the admitted xib files with ibtool.",
		check: COMPARE,
	},
	"icons-asset-catalogs": {
		status: "host",
		does: "The Resources phase compiles the composed asset catalog and app icon under yen-app/inherited, whose YEN-owned files link to or equal their overlay or customization; the bundle driver replaces YEN.icns.",
		check: `53-tracked-host.ts --check fails on a composed entry that is missing, of the wrong kind or names another file; ${COMPARE}.`,
	},
	"info-plist-version": {
		status: "host",
		does: "Xcode processes the inherited YEN-Info.plist with the model's settings, and the bundle driver writes YENBuild and YENCommit.",
		check: `${COMPARE}, one digest per Info.plist key.`,
	},
	entitlements: {
		status: "host",
		does: "The model's settings name the inherited entitlements files for each configuration.",
		check:
			"53-tracked-host.ts --check compares the model's settings with the reference project's.",
	},
	"engine-library": {
		status: "host",
		does: "The host links the pinned engine artifact that yen-app/engine.json declares and does not rebuild it.",
		check:
			"53-tracked-host.ts --check and the preflight of 54-tracked-build.ts fail on a missing, undeclared or changed engine file.",
	},
	shaders: {
		status: "host",
		does: "The shaders are part of the pinned engine artifact the host links.",
		check:
			"53-tracked-host.ts --check and the preflight of 54-tracked-build.ts fail on a changed engine file.",
	},
	fonts: {
		status: "host",
		does: "The fonts are part of the pinned engine artifact the host links.",
		check:
			"53-tracked-host.ts --check and the preflight of 54-tracked-build.ts fail on a changed engine file.",
	},
	"sparkle-framework": {
		status: "host",
		does: "Xcode resolves Sparkle from the pinned package version and embeds it.",
		check: `${COMPARE}, Mach-O files without their signatures.`,
	},
	"sparkle-update-feed": {
		status: "release-only",
		does: "Nothing: the feed is written and signed at release.",
		check: "The release scripts' own checks.",
	},
	"code-signing": {
		status: "host",
		does: "Xcode signs the plug-in and the app ad hoc; Developer ID signing, the hardened runtime and timestamps stay with the release scripts.",
		check: `${COMPARE}; signatures count by presence only.`,
	},
	"shell-integration": {
		status: "host",
		does: `${BUNDLE_PHASE}; the Resources phase copies the engine share folders from yen-app/engine-share.json's artifact.`,
		check: COMPARE,
	},
	terminfo: {
		status: "host",
		does: "The Resources phase copies the terminfo folder of the declared engine share artifact.",
		check: `57-host-bundle.ts --snapshot runs verify_bundle_required_resources on the host bundle and on a copy without terminfo, which must fail; ${COMPARE}.`,
	},
	locales: {
		status: "host",
		does: "The Resources phase copies the engine's locale folder, and the Bundle YEN resources phase rebrands each catalog with the declared msgfmt through the unchanged bundle driver.",
		check: COMPARE,
	},
	themes: {
		status: "host",
		does: `${BUNDLE_PHASE}, with the declared node normalizing the themes.`,
		check: COMPARE,
	},
	"engine-share-resources": {
		status: "host",
		does: "The Resources phase copies the share folders of the engine artifact that yen-app/engine-share.json declares.",
		check: `53-tracked-host.ts --check fails on an undeclared or changed share file; ${COMPARE}.`,
	},
	"cli-resources": {
		status: "host",
		does: `${BUNDLE_PHASE}.`,
		check: COMPARE,
	},
	"bundled-tools": {
		status: "host",
		does: `${BUNDLE_PHASE}, copying the vendored tools in place.`,
		check: `${COMPARE}, Mach-O files without their signatures.`,
	},
	thumbnailers: {
		status: "host",
		does: `${BUNDLE_PHASE}, which compiles the thumbnailers inside the view.`,
		check: `${COMPARE}, Mach-O files without their signatures.`,
	},
	"file-browser": {
		status: "host",
		does: `${BUNDLE_PHASE}.`,
		check: COMPARE,
	},
	notices: {
		status: "host",
		does: `${BUNDLE_PHASE}.`,
		check: COMPARE,
	},
	dmg: {
		status: "release-only",
		does: "Nothing: the DMG is built from the signed release bundle.",
		check: "The release scripts' own checks.",
	},
	notarization: {
		status: "release-only",
		does: "Nothing: notarization needs the Developer ID signed DMG.",
		check: "The release scripts' own checks.",
	},
	"fingerprint-gate": {
		status: "release-only",
		does: "Nothing: the gate runs on the release bundle; the host bundle's files are compared with the reference bundle's instead.",
		check:
			"57-host-bundle.ts --check, which finds a host file that differs from the scanned reference file.",
	},
	"arch-gate": {
		status: "release-only",
		does: "Nothing: the gate runs on the release bundle; every host Mach-O file equals the reference's once signatures are removed, or is a recorded difference.",
		check: "57-host-bundle.ts --check.",
	},
};
