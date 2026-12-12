// Generated-tree gate predicates (`_docs/16-rebuild.md` → Generated-tree
// predicates): re-find every gate predicate that tests a path in
// `yen-terminal/ghostty/` or `yen-terminal/customizations/vendor/`
// (`lib/gate-predicates.ts`), classify each by the authored rules below, and
// write one `gate-predicates` row (GTP) per site.
//
// It fails when a site matches no rule or more than one, when a rule matches
// no site, when a site passes or silently skips with the path absent, when a
// `guarded` rule's guard or a `fails-unless-opt-out` rule's printed notice is
// not in the file, and with `--check` when the committed files differ.
//
// Usage: bun scripts/rebuild/11-gate-predicates.ts [--check]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { findSites, type Site } from "./lib/gate-predicates";
import { RELEASE_RULES } from "./lib/gate-rules-release";
import { REPO_ROOT } from "./lib/host";

export const GTP_ROWS = "rebuild/rows/gate-predicates.jsonl";
export const GTP_RECORD = "rebuild/artifact/gate-predicates.json";
const OWNER_DOC = "_docs/16-rebuild.md";

/** What a gate does when the path its predicate tests is absent. */
export const BEHAVIORS = [
	"fails",
	"fails-unless-opt-out",
	"absence-required",
	"guarded",
	"records",
	"not-a-gate",
	"not-tree",
	"skips-recorded",
	"skips",
	"passes",
] as const;
export type Behavior = (typeof BEHAVIORS)[number];

/** Behaviors a gate may not have: the path is absent and the gate reads green. */
export const OPEN_BEHAVIORS: Behavior[] = ["skips", "passes"];

export interface Rule {
	id: string;
	file: string;
	match: RegExp;
	behavior: Behavior;
	reason: string;
	/** For `guarded`: text that must be in the file, built from the match. */
	guard?: (m: RegExpExecArray) => string;
	/** The file that holds the guard text, when it is not the site's file. */
	guardIn?: string;
	/**
	 * For `guarded`: generated-tree paths (relative to `yen-terminal/`) that
	 * `GHOSTTY_REQUIRED_PATHS` must list, or "site" for the paths the site
	 * tests. `04-verify-branding.sh` fails the release when one is absent.
	 */
	manifest?: string[] | "site";

	/** For `fails-unless-opt-out`: the notice the file prints under the opt-out. */
	says?: string;
	evidence?: "executed" | "source-inspected";
}

const F05 = "scripts/05-detect-failures.sh";
const OPT_OUT_TS = "requireGeneratedPath(";

const OPT_OUT_REASON =
	"requireGeneratedPath fails the test when the path is absent; under the opt-out it prints a SKIP line and the test returns.";

function optOut(file: string, id: string): Rule {
	return {
		id,
		file,
		match: /requireGeneratedPath\(/,
		behavior: "fails-unless-opt-out",
		reason: OPT_OUT_REASON,
		says: OPT_OUT_TS,
		evidence: "executed",
	};
}

function zmxFlag(file: string, id: string): Rule {
	return {
		id,
		file,
		match: /^const vendored = existsSync\(zmx\);$/,
		behavior: "guarded",
		reason:
			"Sets the flag the zmx tests skip on; the file's presence test fails first unless the opt-out is set and printed.",
		guard: () => '"the zmx session tests"',
		evidence: "executed",
	};
}

function zmxSkip(file: string, id: string, match: RegExp): Rule {
	return {
		id,
		file,
		match,
		behavior: "guarded",
		reason:
			"The test skips without the vendored zmx, but the file's presence test fails first unless the opt-out is set and printed.",
		guard: () => '"the zmx session tests"',
		evidence: "executed",
	};
}

export const RULES: Rule[] = [
	{
		id: "02.version-targets",
		file: "scripts/02-sync-versions.sh",
		match: /^if \[ -f "\$(XCODE_PROJECT|INFO_PLIST)" \]; then$/,
		behavior: "fails-unless-opt-out",
		reason:
			"An absent Xcode project or YEN-Info.plist ends the gate 1; under the opt-out it prints a SKIP line and lists the target as skipped.",
		says: "SKIP|generated-tree|02-sync-versions|",
		evidence: "executed",
	},
	{
		id: "03.engine-build-zig",
		file: "scripts/03-verify-components.sh",
		match: /ghostty\/build\.zig/,
		behavior: "fails",
		reason: "Calls fail.",
	},
	{
		id: "05.requires",
		file: F05,
		match:
			/^(?:if )?\[ ! -[fdx] "[^"]+" \](?: \|\| \[ ! -x "[^"]+" \])?(?: && fail |; then$)/,
		behavior: "fails",
		reason:
			"The negated test calls fail, and the gate ends non-zero when any fail ran.",
	},
	{
		id: "05.forbids",
		file: F05,
		match: /^\[ -[ed] "[^"]+" \] && fail /,
		behavior: "absence-required",
		reason: "The path must be absent; its presence calls fail.",
	},
	{
		id: "05.content-after-presence",
		file: F05,
		match:
			/^(?:if )?\[ -[fx] "(\$(?!INFO_PLIST|BIN_PATH|VERSION_JSON)[^"]+)" \](?! \|\|)/,
		behavior: "guarded",
		reason:
			"Reads the content of a path that an earlier negated test of the same path already fails on.",
		guard: (m) => `[ ! -f "${m[1]}" ]`,
	},
	{
		id: "05.info-plist",
		file: F05,
		match: /^if \[ -f "\$INFO_PLIST" \] && command -v/,
		behavior: "guarded",
		reason:
			"Skips the Info.plist checks, but a signed bundle without its Info.plist fails codesign --verify, which calls fail.",
		guard: () => 'codesign --verify --deep --strict "$BUILT_APP"',
		evidence: "executed",
	},
	{
		id: "05.feed-signature",
		evidence: "executed",
		file: F05,
		match: /^if \[ -f "\$VERSION_JSON" \] && \[ -n "\$PUB_KEY" \]/,
		behavior: "guarded",
		reason:
			"PUB_KEY comes from the app's Info.plist; an empty key already calls fail.",
		guard: () => '[ -z "$PUB_KEY" ] && fail "SUPublicEDKey missing"',
	},
	{
		id: "05.arm64-count",
		file: F05,
		match: /^\[ -f "\$BIN_PATH" \] \|\| continue$/,
		behavior: "guarded",
		reason:
			"Skips a missing binary, then the arm64-only count must equal the required binary count or fail runs.",
		guard: () => '[ "$ARM64_ONLY_BINS" -eq "${#REQUIRED_APP_BINS[@]}" ] ||',
	},
	{
		id: "05.signature-binaries",
		file: F05,
		match: /^\[ -f "\$BIN_PATH" \] \|\| \{ fail /,
		behavior: "fails",
		reason: "Calls fail for each missing bundled binary.",
	},
	{
		id: "05.built-app-later-checks",
		file: F05,
		match: /^if \[ -d "\$BUILT_APP" \]; then$/,
		behavior: "guarded",
		reason:
			"Later checks run only on a built app; the build-artifact check already fails when it is absent.",
		guard: () => 'if [ ! -d "$BUILT_APP" ]; then',
	},
	{
		id: "05.sparkle",
		file: F05,
		match: /^if \[ -d "\$SPARKLE_FRAMEWORK" \]; then$/,
		behavior: "fails",
		reason: "Its else branch calls fail.",
	},
	{
		id: "10.mirror-present",
		file: "scripts/10-update-ghostty.sh",
		match: /^if \[ ! -d "\$ghostty_dir" \]; then$/,
		behavior: "fails",
		reason: "Returns 1 with an error.",
	},
	{
		id: "10.claude-md-removed",
		evidence: "executed",
		file: "scripts/10-update-ghostty.sh",
		match: /CLAUDE\.md/,
		behavior: "absence-required",
		reason: "The upstream file must be gone; its presence returns 1.",
	},
	{
		id: "13.default-app",
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: /^if \[ -d "\$DEFAULT_APP_PATH" \]; then$/,
		behavior: "guarded",
		reason:
			"Without the built app the scan uses the DMG, which holds the same app; with neither it exits 1.",
		guard: () => "ERROR: No scan targets found",
	},
	{
		id: "13.app-path",
		file: "scripts/13-scan-artifact-fingerprints.sh",
		match: /^if \[ -n "\$APP_PATH" \] && \[ ! -d "\$APP_PATH" \]; then$/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "bundle.ya",
		file: "scripts/lib/bundle-resource-phases/03-binaries.sh",
		match: /YAZI_VENDOR_DIR\/ya/,
		behavior: "fails",
		reason: "Its else branch exits 1.",
	},
	{
		id: "component.xcframework-count",
		file: "scripts/lib/component-xcode-regression.sh",
		match: /^if \[ -d "\$XCFRAMEWORK_PATH" \]; then$/,
		behavior: "guarded",
		reason:
			"Counts the libraries only when the folder exists; the next test treats an absent folder or a zero count as missing.",
		guard: () => '[ "$XCFRAMEWORK_LIBRARY_COUNT" -eq 0 ]',
	},
	{
		id: "component.xcframework-missing",
		evidence: "executed",
		file: "scripts/lib/component-xcode-regression.sh",
		match: /^if \[ ! -d "\$XCFRAMEWORK_PATH" \] \|\|/,
		behavior: "skips-recorded",
		reason:
			"In the default auto mode it prints a warning and records SKIP|xcode-regression in the gate receipt, because build-release.sh rebuilds the xcframework later; mode always fails. The release flow forces that later run: .agents/skills/update-yen/scripts/run-native-slice-if-needed.sh reruns the slice with YEN_COMPONENT_XCODE_REGRESSION_MODE=always unless Step 4 printed a passing RAN|xcode-regression receipt.",
	},
	{
		id: "vendor-binary.state",
		file: "scripts/lib/vendor-binary.sh",
		match: /^if \[ /,
		behavior: "not-a-gate",
		reason:
			"The vendoring step decides whether to rebuild or reuse a binary; the bundle check in 05-detect-failures.sh fails on a missing one.",
	},
	{
		id: "cli-resolve.candidates",
		file: "scripts/lib/yen-cli-resolve.sh",
		match:
			/^\[\[ -x "\$candidate" \]\] && \{ echo "\$candidate"; return 0; \}$/,
		behavior: "not-a-gate",
		reason:
			"A resolver: an absent candidate falls through to the next one. Only the built app's candidate is in the generated tree.",
	},
	{
		id: "manual.sparkle-plist",
		file: "scripts/manual/11-verify-sparkle-signing.sh",
		match: /INFO_PLIST/,
		behavior: "fails",
		reason: "Sets VERIFICATION_FAILED.",
	},
	{
		id: "manual.applescript-cleanup",
		file: "scripts/manual/15-verify-applescript.sh",
		match: /APP_LAUNCHED/,
		behavior: "not-a-gate",
		reason: "Cleanup: quits the app only when it exists.",
	},
	{
		id: "manual.applescript-bundle",
		evidence: "executed",
		file: "scripts/manual/15-verify-applescript.sh",
		match: /^if \[ ! -[df] "\$(APP_PATH|APP_PLIST_PATH)" \]; then$/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "manual.verify-copy",
		evidence: "executed",
		file: "scripts/manual/18-make-verify-copy.sh",
		match: /\|\| \{$/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "manual.theme-catalog",
		evidence: "executed",
		file: "scripts/manual/26-sync-theme-catalog.sh",
		match: /^if \[ (?:! )?-d "\$BUNDLED_THEMES_DIR/,
		behavior: "fails",
		reason:
			"Falls back to the second themes folder and exits 1 when both are absent.",
	},
	{
		id: "manual.hitch-benchmark",
		file: "scripts/manual/29-run-settings-hitch-benchmark.sh",
		match: /EXECUTABLE/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "manual.loopback-zmx",
		file: "scripts/manual/35-verify-remote-attach-loopback.sh",
		match: /zmx/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "manual.zmx-shutdown",
		file: "scripts/manual/36-check-zmx-shutdown.sh",
		match: /zmx/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "smoke.xcframework-count",
		file: "scripts/native/01-macos-smoke.sh",
		match: /^if \[ -d "\$XCFRAMEWORK_PATH" \]; then$/,
		behavior: "guarded",
		reason:
			"Counts libraries only when the folder exists; xcframework_ready then returns false, and its caller exits 1.",
		guard: () => '[ -d "$XCFRAMEWORK_PATH" ] && [ -f "$info_plist" ]',
	},
	{
		id: "smoke.xcframework-ready",
		file: "scripts/native/01-macos-smoke.sh",
		match: /^\[ -d "\$XCFRAMEWORK_PATH" \] && \[ -f "\$info_plist" \]/,
		behavior: "fails",
		reason:
			"xcframework_ready returns false, and its only caller exits 1 with `YENKit.xcframework is missing or incomplete`.",
	},
	{
		id: "smoke.project-and-app",
		file: "scripts/native/01-macos-smoke.sh",
		match:
			/^if \[ ! -[fx] "\$(XCODE_PROJECT\/project\.pbxproj|LOCAL_APP_BIN)" \]; then$/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "dictation.app",
		file: "scripts/native/02-dictation-live-matrix.sh",
		match: /LOCAL_APP_BIN/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "rebuild.reference-zmx",
		file: "scripts/rebuild/02-reference-record.ts",
		match: /existsSync\(vendored\)/,
		behavior: "records",
		reason:
			"Without the vendored zmx the reference record says `unverified` for its UUID, never verified.",
	},
	{
		id: "rebuild.inventory-replica",
		file: "scripts/rebuild/05-source-inventory.ts",
		match: /existsSync\(finalPath\)/,
		behavior: "records",
		reason:
			"Reads a replica the generator builds in its work folder and records final_matches_overlay=false for an absent file.",
	},
	{
		id: "rebuild.engine-header",
		evidence: "executed",
		file: "scripts/rebuild/30-engine-used-surface.ts",
		match: /EMBEDDER_HEADER/,
		behavior: "fails",
		reason: "Throws.",
	},
	{
		id: "rebuild.lane-files",
		file: "scripts/rebuild/50-native-lanes.ts",
		match: /existsSync\((bundle|done)\)/,
		behavior: "not-tree",
		reason:
			"The tested path is a result bundle or marker in the work folder; the line only names a variable that also holds a generated-tree path elsewhere.",
	},
	{
		id: "rebuild.persisted-state-mirror",
		evidence: "executed",
		file: "scripts/rebuild/60-persisted-state.ts",
		match: /MIRROR_DIR/,
		behavior: "fails",
		reason: "Throws.",
	},
	{
		id: "rebuild.below-floor-mirror",
		evidence: "executed",
		file: "scripts/rebuild/61-below-floor.ts",
		match: /MIRROR_DIR/,
		behavior: "fails",
		reason: "Throws.",
	},
	{
		id: "rebuild.below-floor-output",
		file: "scripts/rebuild/61-below-floor.ts",
		match: /existsSync\(full\) && readFileSync\(full, "utf8"\) === text/,
		behavior: "not-tree",
		reason: "`full` here is the committed output file, not a mirror path.",
	},
	{
		id: "rebuild.defects-mirror",
		evidence: "executed",
		file: "scripts/rebuild/72-baseline-defects.ts",
		match: /^return !existsSync\(join\(ctx\.root, MIRROR\)\);$/,
		behavior: "fails-unless-opt-out",
		reason:
			"A mirror proof on an absent mirror fails; under the opt-out it is skipped and counted in the receipt.",
		says: "mirror_skipped=",
	},
	{
		id: "rebuild.reference-source",
		evidence: "executed",
		file: "scripts/rebuild/lib/reference-source.ts",
		match: /existsSync\(full\)/,
		behavior: "fails",
		reason:
			"Returns null for a file the tree lacks; the defect record then fails the proof, and the admission order tests the file before it calls this.",
	},
	{
		id: "rebuild.reference-source-changed",
		evidence: "executed",
		file: "scripts/rebuild/lib/reference-source.ts",
		match:
			/^if \(!existsSync\(join\(root, MIRROR, path\)\)\) return \{ state: "unproven" \};$/,
		behavior: "fails",
		reason:
			"A mirror file the tree lacks is unproven, so the citation that reads it fails; a tracked cause excuses only a file that exists and moved on.",
	},
	{
		id: "rebuild.trace-replica",
		evidence: "executed",
		file: "scripts/rebuild/lib/trace-overlays.sh",
		match: /GHOSTTY/,
		behavior: "fails",
		reason: "Exits 1.",
	},
	{
		id: "rebuild.budget-zig-packages",
		file: "scripts/rebuild/82-budget-build.ts",
		match: /zig-pkg/,
		behavior: "not-a-gate",
		reason:
			"Keeps the fetched Zig packages of the scratch clone's generated tree across its rebuild; when absent, the next step fetches them and fails if it cannot.",
	},
	{
		id: "rebuild.budget-build-products",
		file: "scripts/rebuild/82-budget-build.ts",
		match: /existsSync\((exe|\s*join\(replica, "yen-terminal\/ghostty)/,
		behavior: "fails",
		reason: "Throws.",
	},
	{
		id: "rebuild.mirror-corpus",
		evidence: "executed",
		file: "scripts/rebuild/lib/upgrade-corpus.ts",
		match: /existsSync\(full\)/,
		behavior: "fails",
		reason:
			"Lists the file as drifted, and both callers throw on any drifted file.",
	},
	optOut(
		"tests/119-vendor-process-guardrails.test.ts",
		"tests.119-engine-config",
	),
	{
		id: "tests.162-fixture",
		file: "tests/162-vendor-build-input-id.test.ts",
		match: /toolDir\(\)/,
		behavior: "not-tree",
		reason: "toolDir is the vendor folder of a scratch fixture repository.",
	},
	optOut("tests/164-zmx-snapshot-unwrap.test.ts", "tests.164-zmx"),
	optOut("tests/165-cli-sessions.test.ts", "tests.165-zmx-present"),
	zmxFlag("tests/165-cli-sessions.test.ts", "tests.165-zmx-flag"),
	zmxSkip(
		"tests/165-cli-sessions.test.ts",
		"tests.165-skips",
		/skipIf\(!vendored\)/,
	),
	optOut(
		"tests/173-cli-sessions-directory-mode.test.ts",
		"tests.173-zmx-present",
	),
	zmxFlag(
		"tests/173-cli-sessions-directory-mode.test.ts",
		"tests.173-zmx-flag",
	),
	zmxSkip(
		"tests/173-cli-sessions-directory-mode.test.ts",
		"tests.173-skips",
		/test\.if\(vendored\)/,
	),
	{
		id: "tests.173-logs",
		file: "tests/173-cli-sessions-directory-mode.test.ts",
		match: /join\(directory, "logs"\)/,
		behavior: "not-tree",
		reason: "`directory` here is a scratch session folder.",
	},
	optOut(
		"tests/179-cli-sessions-inherited-zmx-session.test.ts",
		"tests.179-zmx-present",
	),
	zmxFlag(
		"tests/179-cli-sessions-inherited-zmx-session.test.ts",
		"tests.179-zmx-flag",
	),
	zmxSkip(
		"tests/179-cli-sessions-inherited-zmx-session.test.ts",
		"tests.179-skips",
		/skipIf\(!vendored\)/,
	),
	optOut("tests/181-zmx-daemon-shutdown.test.ts", "tests.181-zmx"),
	optOut(
		"tests/190-rebuild-acceptance-data.test.ts",
		"tests.190-engine-manifests",
	),
	optOut(
		"tests/191-rebuild-source-inventory.test.ts",
		"tests.191-mirror-present",
	),
	{
		id: "tests.191-mirror-state",
		file: "tests/191-rebuild-source-inventory.test.ts",
		match: /return "absent"|skipIf\(state !== "reference"\)/,
		behavior: "guarded",
		reason:
			"An absent mirror skips the tree comparison, but the file's presence test fails first unless the opt-out is set and printed.",
		guard: () => '"the generated-tree comparison"',
		evidence: "executed",
	},
	optOut("tests/193-rebuild-engine-surface.test.ts", "tests.193-mirror"),
	optOut("tests/196-rebuild-upgrade-fixtures.test.ts", "tests.196-mirror"),
	{
		id: "tests.45-opt-out",
		file: "tests/45-overlay-patching.test.ts",
		match: /requireGeneratedPath\(/,
		behavior: "fails-unless-opt-out",
		reason: OPT_OUT_REASON,
		says: OPT_OUT_TS,
		evidence: "executed",
	},
	{
		id: "tests.45-folders",
		evidence: "executed",
		file: "tests/45-overlay-patching.test.ts",
		match: /groups\.filter\(\(folder\) => !existsSync\(join\(dir, folder\)\)\)/,
		behavior: "fails",
		reason: "Collects the missing folders, which the test requires to be none.",
	},
	{
		id: "rebuild.admission-source-text",
		file: "scripts/rebuild/37-admission-order.ts",
		match: /existsSync\(full\) \|\| lstatSync\(full\)\.isSymbolicLink\(\)/,
		behavior: "records",
		reason:
			"A Swift or xib file with no regular file in the generated tree gets no dependency edges and is listed under `unresolved` in the admission record, so `--check` reports the committed record stale.",
	},
	optOut("tests/209-rebuild-upstream-tracking.test.ts", "tests.209-mirror"),
	{
		id: "tests.209-unchanged-file",
		evidence: "executed",
		file: "tests/209-rebuild-upstream-tracking.test.ts",
		match: /existsSync\(file\) && !lstatSync\(file\)\.isSymbolicLink\(\)/,
		behavior: "fails",
		reason:
			"Every unchanged row must be a regular file of the generated tree; a missing file or a symlink fails the expectation that names the row.",
	},
	{
		id: "rebuild.42-mirror",
		evidence: "executed",
		file: "scripts/rebuild/42-adapter-operations.ts",
		match: /existsSync\(join\(mirror, "include\/yen\.h"\)\)/,
		behavior: "fails",
		reason:
			"An absent mirror throws before the sources record is read or written, so the generator exits non-zero.",
	},
	{
		id: "rebuild.65-zmx-trace",
		file: "scripts/rebuild/65-zmx-trace.ts",
		match: /requireGeneratedPath\(/,
		behavior: "fails-unless-opt-out",
		reason:
			"requireGeneratedPath throws when the mirror or the vendored zmx is absent, so the generator exits non-zero; under the opt-out it prints a SKIP line and the trace records the missing fact, which `--check` reports stale.",
		says: OPT_OUT_TS,
		evidence: "executed",
	},
	{
		id: "rebuild.68-linked-engines",
		file: "scripts/rebuild/68-linked-engines.ts",
		match: /requireGeneratedPath\(/,
		behavior: "fails-unless-opt-out",
		reason:
			"requireGeneratedPath throws when the vendored zmx is absent, so the generator exits non-zero; under the opt-out it prints a SKIP line and the record lacks the zmx row, which `--check` reports stale.",
		says: OPT_OUT_TS,
		evidence: "executed",
	},
	{
		id: "rebuild.69-zmx-replay",
		file: "scripts/rebuild/69-zmx-replay.ts",
		match: /requireGeneratedPath\(/,
		behavior: "fails-unless-opt-out",
		reason:
			"requireGeneratedPath throws when the vendored zmx is absent, so the replay exits non-zero; under the opt-out it prints a SKIP line and the generator exits 1 without writing a record.",
		says: OPT_OUT_TS,
		evidence: "executed",
	},
	...RELEASE_RULES,
	{
		id: "rebuild.root-compare-control-times",
		file: "scripts/rebuild/26-root-compare.ts",
		match: /statSync\((sparkle|header)\)\.mtime/,
		behavior: "not-tree",
		reason:
			"The path is a clean root's built copy under the scratch work folder, not the generated tree; statSync throws when it is absent, so the control run fails.",
	},
	{
		id: "rebuild.root-compare-mirror-fact",
		file: "scripts/rebuild/26-root-compare.ts",
		match: /existsSync\(join\(src, PROBE_MIRROR\)\)/,
		behavior: "records",
		reason:
			"Records in the removed-source control whether the clean root's mirror keeps the removed overlay file; the control's verdict is the audit's stale-source finding.",
	},
	{
		id: "rebuild.root-compare-vt-header",
		evidence: "executed",
		file: "scripts/rebuild/26-root-compare.ts",
		match: /!existsSync\(vt\)/,
		behavior: "fails",
		reason: "Throws when the --vt-header file is absent.",
	},
	{
		id: "rebuild.rollback-empty-caches",
		file: "scripts/rebuild/lib/rollback-build.ts",
		match: /return existsSync\(dir\) \? readdirSync\(dir\)\.length : 0;/,
		behavior: "not-tree",
		reason:
			"Counts the entries of a new root's package caches under the scratch work folder, not the generated tree; an absent cache is an empty one, and the build fails when a cache holds an entry.",
	},
	{
		id: "rebuild.rollback-zig-packages",
		evidence: "executed",
		file: "scripts/rebuild/lib/rollback-build.ts",
		match:
			/if \(!existsSync\(dir\)\) throw new Error\("the build unpacked no Zig package"\)/,
		behavior: "fails",
		reason: "Throws when a root's build unpacked no Zig package.",
	},
	{
		id: "rebuild.rollback-zig-package-list",
		file: "scripts/rebuild/lib/rollback-build.ts",
		match: /\.filter\(\(n\) => lstatSync\(join\(dir, n\)\)\.isDirectory\(\)\)/,
		behavior: "not-tree",
		reason:
			"Lists the packages a scratch root unpacked, not the generated tree; 07-rollback-archive.ts --check fails when the list is not the audited root's.",
	},
	{
		id: "rebuild.tracked-host-write",
		file: "scripts/rebuild/53-tracked-host.ts",
		match: /"53-tracked-host --write",/,
		behavior: "fails",
		reason:
			"`--write` copies inherited files from the generated tree; it throws when the tree is absent, under the opt-out too.",
	},
	{
		id: "rebuild.tracked-host-alias",
		evidence: "executed",
		file: "scripts/rebuild/53-tracked-host.ts",
		match: /lstatSync\(join\(tree, a\), \{ throwIfNoEntry: false \}\)/,
		behavior: "fails",
		reason:
			"Runs only with the tree present; an absent alias and a regular file are each a finding.",
	},
	{
		id: "rebuild.tracked-host-check",
		file: "scripts/rebuild/53-tracked-host.ts",
		match: /"53-tracked-host --check against the generated tree",/,
		behavior: "fails-unless-opt-out",
		reason:
			"Without the tree `--check` fails; under the opt-out it prints a SKIP line, skips only the byte comparison and the engine digest, and its receipt says `tree=absent`.",
		says: OPT_OUT_TS,
		evidence: "executed",
	},
	{
		id: "rebuild.tracked-build-tree",
		file: "scripts/rebuild/54-tracked-build.ts",
		match: /"54-tracked-build",/,
		behavior: "fails",
		reason:
			"The build links the engine artifact in the generated tree; the preflight throws when the tree is absent, under the opt-out too.",
	},
	{
		id: "rebuild.tracked-ledger-snapshot",
		file: "scripts/rebuild/56-tracked-ledger.ts",
		match: /"56-tracked-ledger",/,
		behavior: "fails",
		reason:
			"`--snapshot` reads the reference build in the generated tree and throws when it is absent; the ledger check itself reads committed data only.",
	},
	optOut("tests/212-rebuild-tracked-host.test.ts", "tests.212-tree"),
	{
		id: "rebuild.host-bundle-snapshot",
		file: "scripts/rebuild/57-host-bundle.ts",
		match: /"57-host-bundle --snapshot",/,
		behavior: "fails",
		reason:
			"`--snapshot` reads the reference bundle in the generated tree and throws when it is absent; the comparison itself reads committed data only.",
	},
];

export const MANIFEST_FILE = "scripts/lib/ghostty-paths.sh";
const MANIFEST_GATE = "scripts/04-verify-branding.sh";

/** `GHOSTTY_REQUIRED_PATHS`, as repository paths. */
export function manifestPaths(read: (file: string) => string): Set<string> {
	const body =
		/GHOSTTY_REQUIRED_PATHS=\(\n([\s\S]*?)\n\)/.exec(
			read(MANIFEST_FILE),
		)?.[1] ?? "";
	return new Set(
		[...body.matchAll(/^\s*"[fd]\|([^"]+)"$/gm)].map(
			(m) => `yen-terminal/${m[1] as string}`,
		),
	);
}

/** The repository paths a manifest rule requires for a site. */
export function manifestTargets(rule: Rule, site: Site): string[] {
	if (rule.manifest === "site") return site.paths ?? [site.tree_ref];
	return (rule.manifest ?? []).map((p) => `yen-terminal/${p}`);
}

function listed(path: string, manifest: Set<string>): boolean {
	return (
		manifest.has(path) || [...manifest].some((p) => p.startsWith(`${path}/`))
	);
}

function guardProblem(
	rule: Rule,
	m: RegExpExecArray,
	site: Site,
	read: (file: string) => string,
): string | null {
	if (rule.manifest) {
		const manifest = manifestPaths(read);
		const missing = manifestTargets(rule, site).filter(
			(p) => !listed(p, manifest),
		);
		if (manifestTargets(rule, site).length === 0) return "no manifest path";
		if (missing.length > 0)
			return `not in GHOSTTY_REQUIRED_PATHS: ${missing.join(", ")}`;
		if (!read(MANIFEST_GATE).includes("ghostty_paths_verify"))
			return `${MANIFEST_GATE} no longer runs ghostty_paths_verify`;
		return null;
	}
	const guard = rule.guard?.(m);
	const file = rule.guardIn ?? site.file;
	if (!guard || !read(file).includes(guard))
		return `guard not in ${file}: ${guard ?? "(none)"}`;
	return null;
}

function ruleFindings(
	rule: Rule,
	m: RegExpExecArray,
	site: Site,
	read: (file: string) => string,
): Finding[] {
	const where = `GTP-${site.key} (${site.file}:${site.line})`;
	const text = read(site.file);
	const out: Finding[] = [];
	if (OPEN_BEHAVIORS.includes(rule.behavior)) {
		out.push({
			where,
			problem: `${rule.behavior} when the path is absent: ${rule.reason}`,
		});
	}
	if (rule.behavior === "guarded") {
		const problem = guardProblem(rule, m, site, read);
		if (problem) out.push({ where, problem });
	}
	if (
		rule.behavior === "fails-unless-opt-out" &&
		!(rule.says && text.includes(rule.says))
	) {
		out.push({
			where,
			problem: `the opt-out notice is not in the file: ${rule.says ?? "(none)"}`,
		});
	}
	return out;
}

export interface GateResult {
	rows: Row[];
	findings: Finding[];
	rowsText: string;
	recordText: string;
}

function guardText(site: Site, rule: Rule, m: RegExpExecArray): string | null {
	if (rule.manifest) {
		const paths = manifestTargets(rule, site).map((p) =>
			p.replace(/^yen-terminal\//, ""),
		);
		return `GHOSTTY_REQUIRED_PATHS: ${paths.join(", ")}`;
	}
	const guard = rule.guard?.(m);
	if (guard === undefined) return null;
	return rule.guardIn ? `${rule.guardIn}: ${guard}` : guard;
}

function toRow(site: Site, rule: Rule, m: RegExpExecArray): Row {
	return {
		behavior: rule.behavior,
		evidence: rule.evidence ?? "source-inspected",
		file: site.file,
		guard: guardText(site, rule, m),
		id: `GTP-${site.key}`,
		line: site.line,
		owner: OWNER_DOC,
		path: site.tree_ref,
		predicate: site.text,
		reason: rule.reason,
		rule: rule.id,
	};
}

/** Classify each site by exactly one rule; every rule must match a site. */
export function classify(
	sites: Site[],
	rules: Rule[],
	read: (file: string) => string,
): GateResult {
	const findings: Finding[] = [];
	const rows: Row[] = [];
	const used = new Set<string>();
	for (const site of sites) {
		if (site.problem) {
			findings.push({
				where: `${site.file}:${site.line}`,
				problem: site.problem,
			});
			continue;
		}
		const hits = rules
			.filter((r) => r.file === site.file)
			.map((r) => [r, r.match.exec(site.text)] as const)
			.filter((h): h is readonly [Rule, RegExpExecArray] => h[1] !== null);
		if (hits.length !== 1) {
			findings.push({
				where: `${site.file}:${site.line}`,
				problem: `${hits.length} rules match \`${site.text}\`; need exactly 1`,
			});
			continue;
		}
		const [rule, m] = hits[0] as readonly [Rule, RegExpExecArray];
		used.add(rule.id);
		findings.push(...ruleFindings(rule, m, site, read));
		rows.push(toRow(site, rule, m));
	}
	for (const rule of rules) {
		if (!used.has(rule.id))
			findings.push({
				where: `rule ${rule.id}`,
				problem: "matches no predicate site",
			});
	}
	if (sites.length === 0)
		findings.push({ where: "sites", problem: "no predicate site found" });
	const rowsText = canonicalJsonl(rows);
	const counts: Record<string, number> = {};
	for (const row of rows)
		counts[String(row.behavior)] = (counts[String(row.behavior)] ?? 0) + 1;
	const recordText = canonicalJson({
		by_behavior: counts,
		files: new Set(rows.map((r) => r.file)).size,
		rules: rules.length,
		set_digest: sha256(rowsText),
		sites: rows.length,
	});
	return { rows, findings, rowsText, recordText };
}

function main(): void {
	const check = process.argv.includes("--check");
	const result = classify(findSites(REPO_ROOT), RULES, (file) =>
		readFileSync(join(REPO_ROOT, file), "utf8"),
	);
	for (const f of result.findings)
		console.error(`FAIL ${f.where}: ${f.problem}`);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[GTP_ROWS, result.rowsText],
			[GTP_RECORD, result.recordText],
		],
		check,
	);
	const receipt = `sites=${result.rows.length} rules=${RULES.length} findings=${result.findings.length}`;
	if (
		result.findings.length > 0 ||
		(check && stale > 0) ||
		result.rows.length === 0
	) {
		console.error(`FAIL|gate-predicates|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|gate-predicates|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
