import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	HOST_PROJECT,
	LANES,
	treeInvocations,
} from "../scripts/rebuild/lib/native-lanes";

// The host's YENTests target compiles every Swift file of two folders through
// PBXFileSystemSynchronizedRootGroups, but the scripts that RUN tests name suites
// one at a time with `-only-testing:`. Nothing forced a new suite into those lists,
// so suites could be added, compile forever, and never execute — which is exactly
// how TerminalViewContainerTests sat red for weeks against an AGENTS.md
// surface. This gate makes every unlisted suite an explicit, reviewed decision.

const repoRoot = process.cwd();
// Each folder has a floor below its current suite count, so neither can drop
// out of the scan behind the other.
const TEST_FOLDERS = {
	"yen-terminal/overlays/macos/Tests": 100,
	"yen-app/inherited/macos/Tests": 10,
};
const smokeScript = join(repoRoot, "scripts/native/01-macos-smoke.sh");
const componentScript = join(repoRoot, "scripts/03-verify-components.sh");

// Suites deliberately excluded from every run list, each with a recorded reason.
// Adding a name here is a review decision, not a default — an unlisted suite that
// is not in this map fails the gate.
const DOCUMENTED_EXCLUSIONS: Record<string, string> = {
	BenchmarkTests:
		"Upstream-mirrored benchmark harness, declared .enabled(if: false). Nothing to execute.",
};

// Empty on purpose: every compiled suite is on a run list or in
// DOCUMENTED_EXCLUSIONS. The ratchet below still fails if a new suite
// appears without being listed. Do not put names back here.
const KNOWN_UNRUN: readonly string[] = [];

function swiftTestFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			out.push(...swiftTestFiles(full));
		} else if (entry.endsWith(".swift")) {
			out.push(full);
		}
	}
	return out;
}

/** Suite names declared with Swift Testing `struct X {` carrying @Test, or XCTest classes. */
function declaredSuites(): Set<string> {
	const suites = new Set<string>();
	for (const [folder, floor] of Object.entries(TEST_FOLDERS)) {
		const found = suitesIn(join(repoRoot, folder));
		expect(found.size, folder).toBeGreaterThanOrEqual(floor);
		for (const suite of found) suites.add(suite);
	}
	return suites;
}

function suitesIn(testsRoot: string): Set<string> {
	const suites = new Set<string>();
	for (const file of swiftTestFiles(testsRoot)) {
		const source = readFileSync(file, "utf8");
		// Only count types that actually hold tests.
		const hasSwiftTestingCases = /^\s*@Test\b/m.test(source);
		for (const m of source.matchAll(
			/^\s*(?:@\w+(?:\([^)\n]*\))?\s+)*(?:public\s+|internal\s+|final\s+)*(?:struct|class)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^{]*)?\{/gm,
		)) {
			const name = m[1];
			if (!name?.endsWith("Tests")) continue;
			const isXCTestCase = new RegExp(
				`(?:struct|class)\\s+${name}\\s*:[^{]*XCTestCase`,
			).test(source);
			if (isXCTestCase || hasSwiftTestingCases) suites.add(name);
		}
	}
	return suites;
}

function allowlistedSuites(): Set<string> {
	const names = new Set<string>();
	for (const script of [smokeScript, componentScript]) {
		const source = readFileSync(script, "utf8");
		for (const m of source.matchAll(
			/-only-testing:YENTests\/([A-Za-z0-9_]+)/g,
		)) {
			if (m[1]) names.add(m[1]);
		}
	}
	return names;
}

describe("Swift suite allowlist drift", () => {
	test("every compiled Swift suite is either in a run list or a documented exclusion", () => {
		const declared = declaredSuites();
		const allowlisted = allowlistedSuites();

		// Fail closed if either scan set collapses.
		expect(declared.size).toBeGreaterThan(50);
		expect(allowlisted.size).toBeGreaterThan(20);

		const unrun = [...declared]
			.filter((s) => !allowlisted.has(s))
			.filter((s) => !(s in DOCUMENTED_EXCLUSIONS))
			.sort();

		// Ratchet: the backlog is empty. A new unlisted suite is a failure, not
		// a new KNOWN_UNRUN entry. What must never happen again is silent GROWTH.
		const added = unrun.filter((s) => !KNOWN_UNRUN.includes(s));
		expect(
			added,
			`New Swift suite(s) that no script runs:\n  ${added.join("\n  ")}\n` +
				"Add each to a -only-testing list in scripts/native/01-macos-smoke.sh, or record a reason in DOCUMENTED_EXCLUSIONS.",
		).toEqual([]);

		// Shrinking the backlog must also shrink the baseline, or the list rots into
		// permission to stop caring.
		const stale = KNOWN_UNRUN.filter((s) => !unrun.includes(s));
		expect(
			stale,
			`These suites now run (or no longer exist) — remove them from KNOWN_UNRUN:\n  ${stale.join("\n  ")}`,
		).toEqual([]);
	});

	test("every allowlisted -only-testing target resolves to a real suite", () => {
		const declared = declaredSuites();
		const allowlisted = allowlistedSuites();

		// Same floors as the sibling test above, for the same reason. `dangling`
		// is a filter over `allowlisted`, so a collapsed scan set yields [] and
		// this assertion passes having compared nothing -- a gate against run
		// lists that name no real suite, itself reporting clean because it found
		// no run lists. A rewrite that breaks the -only-testing regex is exactly
		// how that collapse happens.
		expect(declared.size).toBeGreaterThan(50);
		expect(allowlisted.size).toBeGreaterThan(20);

		const dangling = [...allowlisted].filter((s) => !declared.has(s)).sort();
		expect(
			dangling,
			`-only-testing targets naming suites that do not exist: ${dangling.join(", ")}`,
		).toEqual([]);
	});

	/** The release slice on a fixture repository with a stand-in xcodebuild that prints what the real one prints for each outcome. */
	function sliceFixture(dir: string) {
		const root = join(dir, "repo");
		const put = (rel: string, body = "") => {
			mkdirSync(dirname(join(root, rel)), { recursive: true });
			writeFileSync(join(root, rel), body);
		};
		mkdirSync(join(root, "scripts/lib"), { recursive: true });
		for (const lib of ["host-app.sh", "native-component-paths.sh"])
			copyFileSync(
				join(repoRoot, "scripts/lib", lib),
				join(root, "scripts/lib", lib),
			);
		for (const suite of [
			"SettingsCommandPaletteDeepLinkTests",
			"SettingsPaneTests",
			"SettingsShortcutsCatalogTests",
			"TerminalCommandPalettePresentationTests",
			"TerminalCommandPaletteJumpTargetsModelTests",
			"TerminalCommandPaletteAuditEdgeCaseTests",
		]) {
			put(`yen-terminal/overlays/macos/Tests/Settings/${suite}.swift`);
		}
		const framework = "yen-terminal/ghostty/macos/YENKit.xcframework";
		put(`${framework}/Info.plist`);
		put(`${framework}/macos-arm64/libyen.a`);

		const bin = join(dir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "xcodebuild"),
			[
				"#!/bin/bash",
				// Only the host project holds the suites of the app that ships.
				'case "$*" in "-project "*"/repo/yen-app/YEN.xcodeproj -scheme YEN "*) ;; *) exit 66 ;; esac',
				'case "$*" in *build-for-testing*) exit 0 ;; esac',
				'case "$STUB_RESULT" in',
				'  pass) echo "Test run with 10 tests in 2 suites passed after 1.0 seconds."; echo "** TEST EXECUTE SUCCEEDED **" ;;',
				'  zero) echo "Executed 0 tests, with 0 failures (0 unexpected) in 0.000 (0.000) seconds"; echo "** TEST EXECUTE SUCCEEDED **" ;;',
				'  fail) echo "Failing tests:"; echo "** TEST EXECUTE FAILED **"; exit 65 ;;',
				"esac",
				"",
			].join("\n"),
		);
		chmodSync(join(bin, "xcodebuild"), 0o755);

		const run = (result: string, mode = "always") =>
			spawnSync(
				"/bin/bash",
				[
					"-c",
					[
						'REPO_ROOT="$1"; DETAILS=""; FAILS=""',
						'fail() { FAILS="$FAILS|$1"; }',
						'gate_unit_ran() { echo "RAN $1 $2"; }',
						'gate_unit_skipped() { echo "SKIPPED $1 $2"; }',
						'source "$2"',
						"run_component_xcode_regression",
						'echo "FAILS=$FAILS"',
					].join("\n"),
					"bash",
					root,
					join(repoRoot, "scripts/lib/component-xcode-regression.sh"),
				],
				{
					encoding: "utf8",
					env: {
						NODE_ENV: "test",
						PATH: `${bin}:/usr/bin:/bin`,
						YEN_COMPONENT_XCODE_REGRESSION_MODE: mode,
						STUB_RESULT: result,
					},
				},
			).stdout;
		return { framework: join(root, framework), run };
	}

	test("the release slice fails when its suites fail or run zero tests", () => {
		// xcodebuild exits 0 with "Executed 0 tests" when an -only-testing name
		// resolves to nothing, so the slice must count its own tests.
		const dir = mkdtempSync(join(tmpdir(), "yen-native-slice-"));
		try {
			const { run } = sliceFixture(dir);

			// One batched invocation of 10 tests in 2 suites.
			const pass = run("pass");
			expect(pass).toContain("RAN xcode-regression suites=2 executed=10");
			expect(pass).toContain("FAILS=\n");

			expect(run("fail")).toContain(
				"|Workspace macOS regression tests failed (targeted xcodebuild test-without-building)",
			);
			expect(run("zero")).toContain(
				"|xcodebuild regression executed zero tests",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the release slice without the engine framework fails when forced and records the skip otherwise", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-native-slice-"));
		try {
			const { framework, run } = sliceFixture(dir);
			expect(run("pass")).toContain("FAILS=\n");
			rmSync(framework, { force: true, recursive: true });
			const forced = run("pass");
			expect(forced).toContain("YENKit.xcframework is missing/incomplete");
			expect(forced).not.toContain("RAN xcode-regression");
			const auto = run("pass", "auto");
			expect(auto).toContain("FAILS=\n");
			expect(auto).toContain("SKIPPED xcode-regression");
			expect(auto).not.toContain("RAN xcode-regression");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the test folders are the ones the host's test target compiles", () => {
		const project = readFileSync(
			join(repoRoot, "yen-app/YEN.xcodeproj/project.pbxproj"),
			"utf8",
		);
		const folders = [
			...project.matchAll(
				/isa = PBXFileSystemSynchronizedRootGroup;.*? path = "?([^";]+\/Tests)"?;/g,
			),
		].map((m) => join("yen-app", m[1] ?? ""));
		expect(folders.sort()).toEqual(Object.keys(TEST_FOLDERS).sort());
	});

	test("the lane runner tests the host project with the suites each script lists", () => {
		const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
		const lane = (name: string) => {
			const found = LANES.find((l) => l.name === name);
			if (!found) throw new Error(`no lane ${name}`);
			return found;
		};
		for (const name of ["native-fast", "native-component-slice"]) {
			const invocations = treeInvocations(lane(name), read);
			expect(invocations.length, name).toBe(1);
			const [inv] = invocations;
			expect(inv?.args.slice(0, 2)).toEqual(["-project", HOST_PROJECT]);
			expect(inv?.only_testing.length).toBeGreaterThan(5);
		}
		expect(HOST_PROJECT).toBe("yen-app/YEN.xcodeproj");
		expect(() => treeInvocations(lane("native-browser"), read)).toThrow(
			"native-browser runs only in the reference app",
		);
		// An array may be left out only while its script does not declare it.
		const restored = (path: string) =>
			`${read(path)}\nWEBPREVIEW_COMMAND_TEST_ARGS=(\n    -scheme YEN\n)\n`;
		expect(() =>
			treeInvocations(lane("native-component-slice"), restored),
		).toThrow("WEBPREVIEW_COMMAND_TEST_ARGS");
	});

	test("documented exclusions stay honest", () => {
		const declared = declaredSuites();
		const allowlisted = allowlistedSuites();

		for (const [name, reason] of Object.entries(DOCUMENTED_EXCLUSIONS)) {
			// A stale exclusion is worse than none: it silently keeps a suite out of
			// the run lists long after the suite is gone or has been re-listed.
			expect(
				declared.has(name),
				`exclusion names a suite that no longer exists: ${name}`,
			).toBe(true);
			expect(
				allowlisted.has(name),
				`${name} is both allowlisted and excluded — drop the exclusion`,
			).toBe(false);
			expect(
				reason.length,
				`exclusion for ${name} needs a real reason`,
			).toBeGreaterThan(40);
		}
	});
});
