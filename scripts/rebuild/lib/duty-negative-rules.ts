// Authored negative tests for the moving path gates whose own lines the
// harness cannot run (`_docs/16-rebuild.md` → Build responsibilities →
// Negative tests of moving gates): a citation of an existing test, found by
// file and test name, or a reason why no test can run before the input
// moves, with what proves the gate at cutover. Each entry must match exactly
// one open row; one that matches none fails the generator.

export interface NegativeRule {
	file: string;
	/** A substring of the normalized predicate line. */
	match: string;
	/** `tests/<file> :: <test name>`; the test file must name `names`. */
	cite?: string;
	/** The file the cited test must name; the gate file when omitted. */
	names?: string;
	/** Why no test can run before the input moves, and what proves it at cutover. */
	reason?: string;
}

const SIGNED =
	"The guard is codesign --verify on the signed app: an unsigned fixture fails it whether or not the path exists, and the harness signs nothing, so no fixture isolates the path. At cutover 57-host-bundle.ts --check compares the signed host and reference bundles path by path.";

const FLOOR =
	"The guard is verify-macos-floor.sh, which reads each plist with plutil and then needs compiled arm64 Mach-O files (lipo, vtool); a plain-file fixture fails it at the first binary whether or not the plist exists, so no fixture isolates the plist. tests/123 runs it on compiled files; at cutover 57-host-bundle.ts --check compares each bundle's Info.plist files.";

export const NEGATIVE_RULES: NegativeRule[] = [
	{
		file: "scripts/02-sync-versions.sh",
		match: 'if [ -f "$XCODE_PROJECT" ]; then',
		cite: "tests/203-rebuild-official-artifact.test.ts :: 02-sync-versions fails without the generated project and prints the opt-out",
	},
	{
		file: "scripts/02-sync-versions.sh",
		match: 'if [ -f "$INFO_PLIST" ]; then',
		cite: "tests/203-rebuild-official-artifact.test.ts :: 02-sync-versions fails without the generated project and prints the opt-out",
	},
	{
		file: "scripts/05-detect-failures.sh",
		match:
			'if [ -f "$INFO_PLIST" ] && command -v /usr/libexec/PlistBuddy &>/dev/null; then',
		reason: SIGNED,
	},
	{
		file: "scripts/05-detect-failures.sh",
		match: '[ -f "$BIN_PATH" ] || continue',
		reason:
			"The guard compares the count of tools that pass assert_arm64_only_binary, which reads each Mach-O header with lipo, with the required count; a plain-file fixture never passes it, so no fixture can show the count fall short by the one removed tool. At cutover 57-host-bundle.ts --check compares each bundled tool between the host and reference bundles.",
	},
	{
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: '[ -f "$code_resources" ] || return 0',
		reason: `${SIGNED} The skip itself is tested by tests/46 "missing CodeResources does not abort codesign scanning".`,
	},
	{
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: 'if [ ! -d "$locale_root" ]; then',
		cite: "tests/218-bundle-resource-gate.test.ts :: fails when the locale folder is missing",
	},
	{
		file: "scripts/lib/build-release-phases/03-overlays.sh",
		match:
			'if [ -f "$PRE_BUILD_PLIST" ] && [ -n "$EXPECTED_SUPUBLIC_EDKEY" ]; then',
		cite: "tests/203-rebuild-official-artifact.test.ts :: 04-verify-branding fails on each path a GTP guard requires and on a missing lazygit",
		names: "scripts/04-verify-branding.sh",
	},
	{
		file: "scripts/lib/build-release-phases/05-verify.sh",
		match:
			'if [ -f "$BUILT_PLIST" ] && [ -n "$EXPECTED_SUPUBLIC_EDKEY" ]; then',
		reason: FLOOR,
	},
	{
		file: "scripts/lib/finalize-build-phases/03-sign.sh",
		match: 'if [ -d "$PLUGINS_DIR" ]; then',
		reason: FLOOR,
	},
	{
		file: "scripts/lib/component-xcode-regression.sh",
		match: 'if [ -d "$XCFRAMEWORK_PATH" ]; then',
		cite: "tests/139-swift-suite-allowlist.test.ts :: the release slice without the engine framework fails when forced and records the skip otherwise",
	},
	{
		file: "scripts/lib/component-xcode-regression.sh",
		match: 'if [ ! -d "$XCFRAMEWORK_PATH" ]',
		cite: "tests/139-swift-suite-allowlist.test.ts :: the release slice without the engine framework fails when forced and records the skip otherwise",
	},
	{
		file: "scripts/lib/bundle-resource-phases/01-themes.sh",
		match: '[ -d "$base" ] || continue',
		cite: "tests/246-bundled-themes.test.ts :: fails when the engine's theme folder is missing or lacks a curated theme",
	},
];
