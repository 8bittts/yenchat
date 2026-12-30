import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	appTestPlist,
	HELPERS,
	runTests,
	SUITES,
} from "../scripts/rebuild/135-vt-app-tests";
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
// surface. This gate allows no unlisted suite.

const repoRoot = process.cwd();
// Each folder has a floor below its current suite count, so neither can drop
// out of the scan behind the other.
const TEST_FOLDERS = {
	"yen-terminal/overlays/macos/Tests": 100,
	"yen-app/inherited/macos/Tests": 10,
};
const smokeScript = join(repoRoot, "scripts/native/01-macos-smoke.sh");
const componentScript = join(repoRoot, "scripts/03-verify-components.sh");
// The smoke lane builds without YEN_VT_DEBUG, so there this suite holds no test.
const DIRECT_FLAG = "#if YEN_VT_DEBUG\n";
// How a suite gets a pane, or the settings that each backend reads on its own.
const USES_BACKEND =
	/SurfaceView\(|TerminalController\(|TerminalController\.newWindow|sleepingTerminal\(|\.controller\(|\bmixedTab\(|: DirectAppTests|TemporaryConfig\(/;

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
	const paths = readdirSync(testsRoot, { recursive: true }) as string[];
	for (const path of paths.filter((p) => p.endsWith(".swift"))) {
		const source = readFileSync(join(testsRoot, path), "utf8");
		if (source.startsWith(DIRECT_FLAG)) continue;
		// Only count types that actually hold tests.
		const hasSwiftTestingCases =
			/^\s*(?:@\w+(?:\([^)\n]*\))?\s+)*@Test\b/m.test(source);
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
	test("every compiled Swift suite is in a run list", () => {
		const declared = declaredSuites();
		const listed = allowlistedSuites();
		expect(
			{
				unrun: [...declared].filter((s) => !listed.has(s)),
				unknown: [...listed].filter((s) => !declared.has(s)),
			},
			"add each unrun suite to the -only-testing list of scripts/native/01-macos-smoke.sh",
		).toEqual({ unrun: [], unknown: [] });
	});

	test("a suite whose tests all have a leading attribute counts too", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-139-led-"));
		try {
			writeFileSync(
				join(root, "Led.swift"),
				"struct LedTests {\n    @MainActor @Test func a() {}\n}\n",
			);
			writeFileSync(join(root, "None.swift"), "struct NoneTests {}\n");
			expect([...suitesIn(root)]).toEqual(["LedTests"]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("the direct pane runner takes every suite that opens a pane or reads the settings", () => {
		const found = Object.keys(TEST_FOLDERS).flatMap((folder) =>
			(
				readdirSync(join(repoRoot, folder), { recursive: true }) as string[]
			).filter((path) => {
				if (!path.endsWith(".swift")) return false;
				const source = readFileSync(join(repoRoot, folder, path), "utf8");
				return source.startsWith(DIRECT_FLAG) || USES_BACKEND.test(source);
			}),
		);
		const inTests = (path: string) => path.split("/Tests/")[1] ?? path;
		const suites = SUITES.map(inTests);
		const taken = [...suites, ...HELPERS.map(inTests)];
		expect(
			found.filter((path) => !taken.includes(path)),
			"add each suite to SUITES in scripts/rebuild/135-vt-app-tests.ts",
		).toEqual([]);
		// A suite that the search does not find could leave the list without a failure.
		expect(
			suites.filter((path) => !found.includes(path)),
			"name in USES_BACKEND how this suite gets its pane",
		).toEqual([]);
		for (const file of HELPERS)
			expect(readFileSync(file, "utf8")).not.toMatch(/@Test\b/);
	});
});

describe("the direct pane runner", () => {
	const passed = (tests: number) =>
		`✔ Test run with ${tests} tests in 1 suite passed after 1.0 seconds.`;
	/** What the tool prints for each suite, by name. */
	const complete = Object.fromEntries(
		SUITES.map((file) => {
			const source = readFileSync(file, "utf8");
			const name = file.split("/").at(-1)?.replace(".swift", "");
			const tests = Array.from(
				source.matchAll(/@Test\b[\s\S]*?func (\w+)\(([^)]*)\)/g),
				([attribute, test, params = ""]) => {
					const labels = Array.from(
						params.matchAll(/(?:^|,)\s*(\w+)/g),
						(match) => `${match[1]}:`,
					).join("");
					const cases = attribute.includes("arguments:")
						? " with 2 test cases"
						: "";
					return `✔ Test ${test}(${labels})${cases} passed after 0.01 seconds.`;
				},
			);
			const suite = `✔ Suite ${name} passed after 0.1 seconds.`;
			return [name, [...tests, suite, passed(tests.length)]];
		}),
	) as Record<string, string[]>;
	const filtered = [
		"✔ Test theFirstPromptIsTheSame(_:) with 2 test cases passed after 5.061 seconds.",
		"✔ Suite DirectSessionTests passed after 71.909 seconds.",
		"✔ Test run with 1 test in 1 suite passed after 71.910 seconds.",
	].join("\n");

	/** The runner with a stand-in tool that prints `last`, or the log of the suite it must run, and ends with 0. */
	function run(
		last: string | Record<string, string[]>,
		filter?: string,
		end = "Open terminals: 0",
	) {
		const root = mkdtempSync(join(tmpdir(), "app-tests-"));
		const tool = join(root, "tool");
		for (const name of Object.keys(complete)) {
			const log = typeof last === "string" ? last : last[name]?.join("\n");
			writeFileSync(join(root, name), `${log}\n`);
		}
		// The third argument is the pattern of one suite.
		writeFileSync(
			tool,
			`#!/bin/sh\necho "◇ Test run started."\nname=\${3#*AppTests??}\ncat "${root}/\${name%%/*}"\necho "${end}"\n`,
		);
		chmodSync(tool, 0o755);
		try {
			return runTests(root, tool, filter);
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	}

	test("a tool that ends with 0 before its tests finish fails", () => {
		for (const filter of [undefined, "DirectSurfaceTests"]) {
			expect(() => run("✔ Test one() passed", filter)).toThrow();
			expect(() => run(passed(0), filter)).toThrow();
		}
		expect(() => run(complete, "NoSuchTest")).toThrow("No app test matches");
	});

	test("each suite runs in its own process and must finish there", () => {
		const names = Object.keys(complete);
		expect(names).toHaveLength(SUITES.length);
		const unfinished = (name: string) => ({
			...complete,
			[name]: (complete[name] ?? []).slice(0, -1),
		});
		// A run of one suite, so that the cost does not grow with the square of the list.
		for (const name of names) {
			const only = `^AppTests\\.${name}/`;
			const other = names.find((one) => one !== name) ?? "";
			expect(run(complete, only).match(/^✔ Suite \w+/gm)).toEqual([
				`✔ Suite ${name}`,
			]);
			expect(() => run(unfinished(name), only)).toThrow(name);
			expect(() =>
				run({ ...complete, [name]: complete[other] ?? [] }, only),
			).toThrow();
		}
		const last = names.at(-1) ?? "";
		expect(() => run(unfinished(last))).toThrow(last);
	}, 60_000);

	test("a suite that leaves a terminal open fails, and so does one that does not say", () => {
		for (const name of ["DirectSessionTests", "DirectWindowTests"]) {
			const only = `^AppTests\\.${name}/`;
			expect(() => run(complete, only, "Open terminals: 2")).toThrow(
				`${name} left 2 terminals open`,
			);
		}
		expect(() => run(complete, undefined, "Open terminals: 2")).toThrow(
			"left 2 terminals open",
		);
		expect(() => run(complete, undefined, "")).toThrow("Open terminals");
	});

	test("a suite without a test fails, and so does one that is listed twice", () => {
		const dir = mkdtempSync(join(tmpdir(), "app-suite-"));
		const empty = join(dir, "NoTests.swift");
		writeFileSync(empty, "struct NoTests {}\n");
		try {
			for (const [file, why] of [
				[empty, "NoTests has no test"],
				[SUITES[0] ?? "", "A suite is listed twice"],
			] as const) {
				SUITES.push(file);
				try {
					expect(() => run(complete)).toThrow(why);
				} finally {
					SUITES.pop();
				}
			}
		} finally {
			rmSync(dir, { force: true, recursive: true });
		}
	});

	test("two tools have distinct preference domains", () => {
		const id = () =>
			appTestPlist().match(
				/<key>CFBundleIdentifier<\/key><string>([a-zA-Z0-9.-]+)<\/string>/,
			)?.[1];
		const first = id();
		const second = id();
		expect(first).toBeDefined();
		expect(second).toBeDefined();
		expect(first).not.toBe(second);
	});
	test("a filter cannot claim an unrelated test or just part of a suite", () => {
		expect(() => run(filtered, "DirectSurfaceTests")).toThrow();
		expect(() => run(filtered, "DirectSessionTests")).toThrow();
	});
	test("a complete run passes", () => {
		const runs = run(complete).match(/^✔ Test run with/gm);
		expect(runs).toHaveLength(SUITES.length);
		expect(run(filtered, "theFirstPromptIsTheSame")).toContain("Test run with");
	});

	test("filters use the test module and Swift argument labels", () => {
		const id = String.raw`^AppTests\.DirectSessionTests/theFirstPromptIsTheSame\(_:\)$`;
		expect(run(filtered, id)).toContain("Test run with");
		expect(() => run(filtered, id.replace("AppTests", "YEN"))).toThrow();
		expect(() => run(filtered, id.replace("_:", ""))).toThrow();
	});

	test("both backend cases must pass even when filtered", () => {
		const name = "aNewAppearanceReachesTheWindowColors";
		const id = String.raw`^AppTests\.DirectSurfaceTests/${name}\(direct:\)$`;
		const paired = filtered
			.replace("DirectSessionTests", "DirectSurfaceTests")
			.replace("theFirstPromptIsTheSame(_:)", `${name}(direct:)`);
		expect(run(paired, id)).toContain("Test run with");
		for (const cases of ["", " with 1 test case", " with 3 test cases"]) {
			const log = paired.replace(" with 2 test cases", cases);
			expect(() => run(log, id)).toThrow();
		}
		expect(() => run(paired.replace("direct:", "_:"), name)).toThrow();
	});

	/** A complete run in which one suite prints `lines`. */
	const withSession = (lines: string[]) => ({
		...complete,
		DirectSessionTests: lines,
	});
	const session = complete.DirectSessionTests ?? [];

	test("the full run needs both session attachment orders", () => {
		const both =
			"bothKindsOfPaneAttachOneSession(directFirst:) with 2 test cases";
		expect(session.join("\n")).toContain(both);
		const one = session.map((line) =>
			line.replace(both, both.replace("2 test cases", "1 test case")),
		);
		expect(() => run(withSession(one))).toThrow();
	});

	test("the total cannot hide a skip, missing test, duplicate or missing suite", () => {
		const results = session.slice(0, -1);
		const summary = session.slice(-1);
		const only = String.raw`^AppTests\.DirectSessionTests/`;
		expect(run(withSession(session), only)).toContain("Test run with");
		for (const lines of [
			["✘ Test releasingTheViewEndsItsChild() skipped."],
			[...results, "✘ Test releasingTheViewEndsItsChild() skipped."],
			[],
			results.slice(1),
			[...results.slice(1, 2), ...results.slice(1)],
			results.slice(0, -1),
			[...results, ...summary],
		]) {
			expect(() => run(withSession([...lines, ...summary]), only)).toThrow();
		}
	});

	test("a filtered run still needs individual passes and one final summary", () => {
		for (const log of [
			passed(1),
			filtered.replace("1 test in", "2 tests in"),
			filtered.replace("1 suite", "2 suites"),
			filtered.replace("2 test cases", "0 test cases"),
			filtered.replace("passed after 5.061 seconds.", "skipped."),
			filtered.replace("71.910 seconds.", ""),
			`${filtered}\n◇ Test anotherTest() started.`,
			`${filtered}\n${filtered}`,
		]) {
			expect(() => run(log, "theFirstPromptIsTheSame")).toThrow();
		}
	});
});

describe("the native slice of a release", () => {
	const scratch: string[] = [];
	afterAll(() => {
		for (const dir of scratch) rmSync(dir, { force: true, recursive: true });
	});

	/** The slice on a fixture repository with a stand-in xcodebuild that prints what the real one prints for each outcome. */
	function sliceFixture() {
		const dir = mkdtempSync(join(tmpdir(), "yen-native-slice-"));
		scratch.push(dir);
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
		]) {
			put(`yen-terminal/overlays/macos/Tests/Settings/${suite}.swift`);
		}
		const framework = "yen-terminal/ghostty/macos/YENKit.xcframework";
		put(`${framework}/Info.plist`);
		put(`${framework}/macos-arm64/libyen.a`);

		const bin = join(dir, "bin");
		mkdirSync(bin);
		writeFileSync(
			join(bin, "bun"),
			'#!/bin/bash\ncase "$1" in *143-app-share.ts) exit 0 ;; esac\nprintf fixture > "$2/yen-zstd" && chmod +x "$2/yen-zstd"\n',
			{ mode: 0o755 },
		);
		writeFileSync(
			join(bin, "xcodebuild"),
			[
				"#!/bin/bash",
				// Only the host project holds the suites of the app that ships.
				'case "$*" in "-project "*"/repo/yen-app/YEN.xcodeproj -scheme YEN "*) ;; *) exit 66 ;; esac',
				'case "$*:$STUB_RESULT" in',
				'  *build-for-testing*:build) echo "New.swift:1:8: error: no such module"; exit 65 ;;',
				"  *build-for-testing*) exit 0 ;;",
				"esac",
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
						'echo -e "DETAILS=$DETAILS"',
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
		return { bin, framework: join(root, framework), put, root, run };
	}

	test("passes only when suites ran, and names each other cause alone", () => {
		const { run } = sliceFixture();
		const pass = run("pass");
		expect(pass).toContain("RAN xcode-regression suites=2 executed=10");
		expect(pass).toContain("FAILS=\n");
		const failures = (out: string) =>
			/^FAILS=\|(.*)$/m.exec(out)?.[1]?.split("|");
		// xcodebuild exits 0 when a suite name matches nothing.
		expect(failures(run("zero"))).toEqual([
			expect.stringContaining("executed zero tests"),
		]);
		const failed = run("fail");
		expect(failures(failed)).toEqual([
			expect.stringContaining("regression tests failed"),
		]);
		const unbuilt = run("build");
		expect(failures(unbuilt)).toEqual([
			expect.stringContaining("regression build failed"),
		]);
		expect(unbuilt).toContain("New.swift:1:8: error: no such module");
		for (const out of [failed, unbuilt])
			expect(out).toContain("SKIPPED xcode-regression");
	});

	test("auto mode skips only when git shows that nothing native changed", () => {
		const { bin, put, root, run } = sliceFixture();
		for (const args of [
			["init", "-q"],
			["add", "."],
			["commit", "-qm", "v1.0: a release"],
		])
			expect(spawnSync("/usr/bin/git", args, { cwd: root }).status).toBe(0);
		expect(run("pass", "auto")).toContain(
			"SKIPPED xcode-regression no native macOS changes",
		);

		put("yen-terminal/overlays/macos/Sources/New.swift");
		expect(run("pass", "auto")).toContain("RAN xcode-regression");
		rmSync(join(root, "yen-terminal/overlays/macos/Sources/New.swift"));

		writeFileSync(
			join(bin, "git"),
			'#!/bin/bash\ncase " $* " in *" diff "*) echo "fatal: bad object" >&2; exit 128 ;; esac\nexec /usr/bin/git "$@"\n',
			{ mode: 0o755 },
		);
		expect(run("pass", "auto")).toContain("RAN xcode-regression");
	});

	test("without the engine framework it fails when forced and records the skip otherwise", () => {
		const { framework, run } = sliceFixture();
		rmSync(framework, { force: true, recursive: true });
		const forced = run("pass");
		expect(forced).toContain("YENKit.xcframework is missing/incomplete");
		expect(forced).not.toContain("RAN xcode-regression");
		const auto = run("pass", "auto");
		expect(auto).toContain("FAILS=\n");
		expect(auto).toContain("SKIPPED xcode-regression");
		expect(auto).not.toContain("RAN xcode-regression");
	});
});

describe("the host's test target", () => {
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
	});
});
