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
import { passedCaptures } from "../scripts/rebuild/124-row-waits";
import { LANES, treeInvocations } from "../scripts/rebuild/lib/native-lanes";

// 50-native-lanes.ts is the one judge of a native lane, so its exit status must
// say whether the tests passed. `--recapture` reads saved results and launches
// nothing, so it stands in for a run here.

const ROOT = join(import.meta.dir, "..");
const INPUTS = `sha256:${"d".repeat(64)}`;
const work = mkdtempSync(join(tmpdir(), "yen-454-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const LISTED = LANES.filter((lane) => lane.name === "native-fast")
	.flatMap((lane) =>
		treeInvocations(lane, (path) => readFileSync(join(ROOT, path), "utf8")),
	)
	.flatMap((inv) => inv.only_testing)
	.map((id) => id.split("/")[1] as string);

interface Run {
	exit?: number | null;
	changed?: string[];
	receipt?: boolean;
	/** The suites of the lane that ran, beside the one with `results`. */
	suites?: string[];
}

/** `--recapture` over the saved results of a run, and the capture it leaves. */
function judge(
	name: string,
	results: [test: string, result: string][],
	{ exit = 0, changed = [], receipt = true, suites = LISTED }: Run = {},
) {
	const dir = join(work, name);
	mkdirSync(join(dir, "dd/Build/Products"), { recursive: true });
	mkdirSync(join(dir, "lanes/native-fast"), { recursive: true });
	if (receipt)
		writeFileSync(
			join(dir, "lanes/native-fast/receipt.json"),
			JSON.stringify({
				lane: "native-fast",
				host_inputs: INPUTS,
				invocations: [{ array: "XCODE_TEST_ARGS", exit }],
				operator_state: { changed },
			}),
		);
	const suite = (name: string, tests: [test: string, result: string][]) => ({
		nodeType: "Test Suite",
		name,
		children: tests.map(([test, result]) => ({
			nodeType: "Test Case",
			name: test,
			result,
		})),
	});
	writeFileSync(
		join(dir, "lanes/native-fast/XCODE_TEST_ARGS.tests.json"),
		JSON.stringify({
			testNodes: [
				{
					nodeType: "Unit test bundle",
					name: "YENTests",
					children: [
						suite("Suite", results),
						...suites.map((s) => suite(s, [["listed()", "Passed"]])),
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
	const capture = join(dir, "lanes/native-fast/capture.json");
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		capture: existsSync(capture)
			? JSON.parse(readFileSync(capture, "utf8"))
			: null,
	};
}

describe("the verdict of a native lane", () => {
	test("a lane whose tests all pass succeeds", () => {
		const r = judge("pass", [["a()", "Passed"]]);
		expect(r).toMatchObject({ status: 0 });
		expect(r.out).toContain(`tests=${LISTED.length + 1}`);
		expect(r.capture).toMatchObject({ host_inputs: INPUTS, failures: [] });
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
		const none = { suites: [] };
		expect(judge("empty", [], none).status).toBe(1);
		expect(judge("only-skips", [["c()", "Skipped"]], none).status).toBe(1);
	});

	const PASS: [string, string][] = [["a()", "Passed"]];

	test("a lane whose xcodebuild failed, or was stopped, fails and its capture says so", () => {
		for (const exit of [65, null]) {
			const r = judge(`exit-${exit}`, PASS, { exit });
			expect(r.status).toBe(1);
			expect(r.capture?.failures).toEqual([
				`XCODE_TEST_ARGS: xcodebuild exited ${exit}`,
			]);
		}
	});

	test("a lane that changed the operator's state fails and its capture says so", () => {
		const r = judge("changed", PASS, { changed: ["Library/x"] });
		expect(r.status).toBe(1);
		expect(r.capture?.failures).toEqual(["operator state changed: Library/x"]);
	});

	test("a run that was cut off before its receipt leaves no capture", () => {
		expect(judge("cut", PASS, { receipt: false })).toMatchObject({
			status: 1,
			capture: null,
		});
	});

	test("only the capture of a run that passed on this tree's sources reaches the record", () => {
		const saved = (name: string, run: Run = {}) => {
			judge(name, PASS, run);
			return join(work, name, "lanes/native-fast/capture.json");
		};
		const good = saved("good");
		expect(passedCaptures(good, INPUTS)).toHaveLength(1);
		expect(() => passedCaptures(good, "sha256:other")).toThrow(
			"native-fast: ran on other sources",
		);
		expect(() =>
			passedCaptures(`${good},${saved("bad", { exit: 65 })}`, INPUTS),
		).toThrow("native-fast: XCODE_TEST_ARGS: xcodebuild exited 65");
		const old = saved("old");
		const { host_inputs: _, ...rest } = JSON.parse(readFileSync(old, "utf8"));
		writeFileSync(old, JSON.stringify(rest));
		expect(() => passedCaptures(old, INPUTS)).toThrow("other sources");
	});

	test("a listed suite that ran no test fails the lane and is named", () => {
		const [first = "", ...suites] = LISTED;
		const r = judge("missing", PASS, { suites });
		expect(r.status).toBe(1);
		expect(r.out).toContain(`FAIL ${first} ran no test`);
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
