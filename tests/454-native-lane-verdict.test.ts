import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
