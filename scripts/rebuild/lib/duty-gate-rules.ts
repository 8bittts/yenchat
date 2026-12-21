// Authored dispositions for the path-dependent gates the generated-tree
// scanner does not list (`_docs/16-rebuild.md` → Build responsibilities):
// each predicate on an overlay source path, and each predicate on a
// generated-tree path that `gate-predicates.ts` cannot resolve because the
// path arrives as a function argument. A scanned site with no rule, and a
// rule that matches no site, fail the generator. A line that also tests a
// generated-tree path keeps its `GTP` row and needs no rule here.

export type Behavior =
	| "absence-required"
	| "fails"
	| "fails-unless-opt-out"
	| "guarded"
	| "not-a-gate"
	| "passes"
	| "records"
	| "reports"
	| "skips-recorded";

export interface GateRule {
	file: string;
	/** A substring of the normalized predicate line. */
	match: string;
	behavior: Behavior;
	/** For `guarded`: the check that fails in its place, as `file: anchor`. */
	guard?: string;
	reason: string;
}

/** An authored site: a predicate a scanner cannot find, with the path it tests. */
export interface ExtraSite extends GateRule {
	path: string;
}

export const OVERLAY_RULES: GateRule[] = [
	{
		file: "scripts/04-verify-branding.sh",
		match: '[ ! -f "$APPLE_SCRIPT_OVERLAY_SDEF" ] && add_issue',
		behavior: "fails",
		reason: "Adds an issue, and the branding gate exits 1 on any issue.",
	},
	{
		file: "scripts/41-lint-swift-view-modifiers.sh",
		match: 'if [ ! -d "$SCAN_DIR" ]; then',
		behavior: "fails",
		reason: "Exits 1 when the overlay sources are absent.",
	},
	{
		file: "scripts/lib/build-release-phases/04-build.sh",
		match: 'if [ ! -f "$keybind_file" ]; then',
		behavior: "guarded",
		guard:
			'scripts/04-verify-branding.sh: grep -q "performAllowlistedControlAction" "ghostty/macos/Sources/Features/App Intents/KeybindIntent.swift"',
		reason:
			"Records a finding that fails only when YEN_APP_INTENTS_GATE_MODE=enforce. Without the overlay the generated copy is upstream's, which lacks the allowlist guard the overlay alone holds, and the branding gate that 05-verify.sh runs fails on it.",
	},
	{
		file: "scripts/lib/build-release-phases/04-build.sh",
		match: 'if [ ! -f "$details_file" ]; then',
		behavior: "guarded",
		guard:
			'scripts/04-verify-branding.sh: grep -q "requestIntentPermission(scope: .read)"',
		reason:
			"Records a finding that fails only when YEN_APP_INTENTS_GATE_MODE=enforce. Without the overlay the generated copy is upstream's, which lacks the read-scope permission request the overlay alone holds, and the branding gate that 05-verify.sh runs fails on it.",
	},
	...[
		"SETTINGS_DEEPLINK_TEST",
		"SETTINGS_PANE_TEST",
		"SETTINGS_SHORTCUTS_CATALOG_TEST",
		"COMMAND_PALETTE_PRESENTATION_TEST",
		"COMMAND_PALETTE_JUMP_TARGETS_TEST",
		"COMMAND_PALETTE_EDGE_CASES_TEST",
	].map(
		(name): GateRule => ({
			file: "scripts/lib/component-xcode-regression.sh",
			match: `[ -f "$${name}" ]`,
			behavior: "guarded",
			guard:
				'scripts/lib/component-xcode-regression.sh: fail "Missing macOS regression test:',
			reason:
				"Runs the Xcode slice only when every test source exists; the loop above fails on each missing one.",
		}),
	),
	{
		file: "scripts/lib/overlay-phases/06-copy.sh",
		match: 'if [ -f "$INTENT_PERMISSION_OVERLAY" ]; then',
		behavior: "guarded",
		guard:
			'scripts/04-verify-branding.sh: grep -q "enum IntentPermissionScope"',
		reason:
			"Copies the permission helper only when it exists; the branding gate fails when the generated copy lacks its scope enum.",
	},
	{
		file: "scripts/lib/overlay-verification.sh",
		match: 'if [ ! -f "overlays/macos/YEN.sdef" ]; then',
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		file: "scripts/manual/26-sync-theme-catalog.sh",
		match: 'if [ ! -f "$SETTINGS_THEME_CATALOG_PATH" ]; then',
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		file: "tests/346-ide-native-removal.test.ts",
		match: 'existsSync(join(macos, "Sources/Features/Review"))',
		behavior: "absence-required",
		reason:
			"The expectation fails while the removed review source folder exists (decision ide-removal).",
	},
	{
		file: "tests/346-ide-native-removal.test.ts",
		match: 'existsSync(join(macos, "Tests/Review"))',
		behavior: "absence-required",
		reason:
			"The expectation fails while the removed review test folder exists (decision ide-removal).",
	},
	{
		file: "tests/347-ide-native-remnants.test.ts",
		match: 'existsSync(join(macos, "..", rel))',
		behavior: "absence-required",
		reason:
			"The expectation fails while any removed Git drawer file exists (decision ide-removal).",
	},
];

const APP = "yen-terminal/ghostty/zig-out/YEN.app";

export const EXTRA_SITES: ExtraSite[] = [
	{
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: 'if [ ! -d "$locale_root" ]; then',
		path: `${APP}/Contents/Resources/locale`,
		behavior: "guarded",
		guard:
			'scripts/13-scan-artifact-fingerprints.sh: if [ "$REMAINING_FINDINGS" -gt 0 ] && [ "$GATE_MODE" = "enforce" ]; then',
		reason:
			"Records a locale:missing finding when the folder is absent; the scan exits 2 in enforce mode on any finding the allowlist leaves.",
	},
	{
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: '[ -f "$code_resources" ] || return 0',
		path: `${APP}/Contents/_CodeSignature/CodeResources`,
		behavior: "guarded",
		guard:
			'scripts/05-detect-failures.sh: codesign --verify --deep --strict "$BUILT_APP"',
		reason:
			"Scans signature metadata only when it exists; the post-build gate fails an app whose signature does not verify.",
	},
	{
		file: "scripts/lib/bundle-resource-phases/01-themes.sh",
		match: '[ -d "$base" ] || continue',
		path: "yen-terminal/ghostty/zig-out/share/yen/themes",
		behavior: "guarded",
		guard:
			'scripts/lib/bundle-resource-phases/01-themes.sh: if [ -z "$(ls -A "$BUNDLED_THEMES_DIR" 2>/dev/null)" ]; then',
		reason:
			"Skips an absent theme source folder; a curated theme found in neither folder fails the phase.",
	},
];
