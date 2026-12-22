import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	runTestHost,
	TEST_HOST_CONFIG,
	testsFromResults,
} from "../scripts/rebuild/50-native-lanes";

// 50-native-lanes.ts is the one judge of a native lane, so its exit status must
// say whether the tests passed. `--recapture` reads saved results and launches
// nothing, so it stands in for a run here.

const ROOT = join(import.meta.dir, "..");
const work = mkdtempSync(join(tmpdir(), "yen-454-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function judge(name: string, results: [test: string, result: string][]) {
	const dir = join(work, name);
	mkdirSync(join(dir, "dd/Build/Products"), { recursive: true });
	mkdirSync(join(dir, "lanes/native-fast"), { recursive: true });
	writeFileSync(
		join(dir, "lanes/native-fast/XCODE_TEST_ARGS.tests.json"),
		JSON.stringify({
			testNodes: [
				{
					nodeType: "Unit test bundle",
					name: "YENTests",
					children: [
						{
							nodeType: "Test Suite",
							name: "Suite",
							children: results.map(([test, result]) => ({
								nodeType: "Test Case",
								name: test,
								result,
							})),
						},
					],
				},
			],
		}),
	);
	const r = spawnSync(
		"bun",
		[
			join(ROOT, "scripts/rebuild/50-native-lanes.ts"),
			...["--work", dir, "--derived-data", join(dir, "dd")],
			...["--recapture", "native-fast"],
		],
		{ encoding: "utf8" },
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("the verdict of a native lane", () => {
	test("a lane whose tests all pass succeeds", () => {
		const r = judge("pass", [["a()", "Passed"]]);
		expect(r).toMatchObject({ status: 0 });
		expect(r.out).toContain("tests=1");
	});

	test("one failed test fails the lane and is named", () => {
		const r = judge("fail", [
			["a()", "Passed"],
			["b()", "Failed"],
		]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL YENTests/Suite/b(): failed");
	});

	test("a skipped test is named, and does not fail the lane", () => {
		const r = judge("skip", [
			["a()", "Passed"],
			["c()", "Skipped"],
		]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP YENTests/Suite/c()");
	});

	test("a lane that passed no test fails", () => {
		expect(judge("empty", []).status).toBe(1);
		expect(judge("only-skips", [["c()", "Skipped"]]).status).toBe(1);
	});
});

describe("the result bundle of a lane", () => {
	// 50-native-lanes.ts reads which tests ran, and how each ended, from the
	// result bundle xcodebuild writes.

	describe("result bundle reading", () => {
		test("reads each test case with its suite path, result, cases and reason", () => {
			const tree = {
				testNodes: [
					{
						nodeType: "Test Plan",
						name: "YEN",
						children: [
							{
								nodeType: "Unit test bundle",
								name: "YENTests",
								children: [
									{
										nodeType: "Test Suite",
										name: "Outer",
										children: [
											{ nodeType: "Test Case", name: "a()", result: "Passed" },
											{
												nodeType: "Test Case",
												name: "b(value:)",
												result: "Passed",
												children: [
													{
														nodeType: "Arguments",
														name: "1",
														result: "Passed",
													},
													{
														nodeType: "Arguments",
														name: "2",
														result: "Passed",
													},
												],
											},
											{
												nodeType: "Test Case",
												name: "c()",
												result: "Failed",
												children: [
													{
														nodeType: "Failure Message",
														name: "/Users/dev/x/File.swift:3: Expectation failed",
													},
												],
											},
											{
												nodeType: "Test Suite",
												name: "Inner",
												children: [
													{
														nodeType: "Test Case",
														name: "d()",
														result: "Skipped",
													},
												],
											},
										],
									},
								],
							},
						],
					},
				],
			};
			expect(testsFromResults(tree)).toEqual([
				{
					target: "YENTests",
					suite: "Outer",
					test: "a()",
					identifier: "YENTests/Outer/a()",
					result: "passed",
					cases: null,
					reason: null,
				},
				{
					target: "YENTests",
					suite: "Outer",
					test: "b(value:)",
					identifier: "YENTests/Outer/b(value:)",
					result: "passed",
					cases: 2,
					reason: null,
				},
				{
					target: "YENTests",
					suite: "Outer",
					test: "c()",
					identifier: "YENTests/Outer/c()",
					result: "failed",
					cases: null,
					reason: "File.swift:3: Expectation failed",
				},
				{
					target: "YENTests",
					suite: "Outer/Inner",
					test: "d()",
					identifier: "YENTests/Outer/Inner/d()",
					result: "skipped",
					cases: null,
					reason: null,
				},
			]);
		});
	});
});

// The app that hosts the native tests reads the config that YEN.xctestplan
// names. When that file is missing, the host's terminal starts in the
// inherited folder and macOS can ask for access to it during a run, so the
// lane runner writes the file before it starts xcodebuild.
describe("the config of the test host", () => {
	const scratch = mkdtempSync(join(tmpdir(), "yen-453-"));
	afterAll(() => rmSync(scratch, { recursive: true, force: true }));

	const show = (config: string) =>
		runTestHost(["/bin/cat", config], {}, config).stdout.toString();

	test("a missing config exists by the time the test host starts", () => {
		const config = join(scratch, "new/testing_config.yen");
		expect(show(config)).toBe("working-directory = /tmp/YEN\n");
	});

	test("a config that exists is left as it is", () => {
		const config = join(scratch, "testing_config.yen");
		writeFileSync(config, "font-size = 9\n");
		expect(show(config)).toBe("font-size = 9\n");
	});

	test("the file is the one the test plan names, and xcodebuild starts only through it", () => {
		const root = join(import.meta.dir, "..");
		const plan = join(root, "yen-app/inherited/macos/YEN.xctestplan");
		expect(existsSync(plan)).toBe(true);
		expect(readFileSync(plan, "utf8").replaceAll("\\/", "/")).toContain(
			`"${TEST_HOST_CONFIG}"`,
		);
		const runner = readFileSync(
			join(root, "scripts/rebuild/50-native-lanes.ts"),
			"utf8",
		);
		expect(runner.match(/\["xcodebuild"/g)).toHaveLength(1);
		expect(runner).toMatch(/runTestHost\(\s*\["xcodebuild"/);
	});
});
