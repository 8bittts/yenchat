import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Row,
	readRegistry,
	validateRowSetFile,
} from "../scripts/lib/rebuild-data";
import { testsFromResults } from "../scripts/rebuild/50-native-lanes";
import {
	dispositionFindings,
	recordedSkips,
	recordedTests,
	report,
} from "../scripts/rebuild/52-compare-native-lane";
import {
	compareLane,
	comparisonFails,
	LANES,
	type LaneCapture,
	laneInvocations,
} from "../scripts/rebuild/lib/native-lanes";
import { declaredTests } from "../scripts/rebuild/lib/swift-tests";

// The native test record (_docs/16-rebuild.md -> Native test record) is
// generated from lane runs on the reference build, so these checks read only
// committed files and git objects: the set is canonical and matches the
// digest its generator wrote, each lane is defined by its script at the
// reference app commit, every executed identifier traces to a declaration,
// and the lane comparison fails on a missing, skipped, failed or empty run,
// including a failure or skip of a test the record does not hold. Every
// declared test no executed lane ran has exactly one authored disposition.

const repoRoot = process.cwd();
const SETS = {
	"native-tests-executed": "rebuild/rows/native-tests-executed.jsonl",
	"native-tests-not-executed": "rebuild/rows/native-tests-not-executed.jsonl",
};

function sha256(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function gitShow(commit: string, path: string): string | null {
	const result = spawnSync("git", ["show", `${commit}:${path}`], {
		cwd: repoRoot,
		encoding: "utf8",
		maxBuffer: 1 << 28,
	});
	return result.status === 0 ? result.stdout : null;
}

interface LaneSummary {
	name: string;
	status: "executed" | "blocked";
	blocked_reason: string | null;
	executed?: number;
	counts: Record<string, number>;
	invocations: { script: string; array: string; args: string[] }[];
}

const summary = JSON.parse(
	readFileSync(join(repoRoot, "rebuild/native-tests.json"), "utf8"),
) as {
	reference: { app_commit: string };
	lanes: LaneSummary[];
	sets: Record<string, string>;
	counts: { declared: number; not_executed: number };
};
const setTexts = Object.fromEntries(
	Object.entries(SETS).map(([name, path]) => [
		name,
		readFileSync(join(repoRoot, path), "utf8"),
	]),
);
const rowsText = setTexts["native-tests-executed"] ?? "";
const rows = Object.values(setTexts)
	.join("")
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line) as Row);
const appCommit = summary.reference.app_commit;
const reference = JSON.parse(
	readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
) as { app: { commit: string } };
const sourceRows = readFileSync(
	join(repoRoot, "rebuild/rows/source-files.jsonl"),
	"utf8",
)
	.split("\n")
	.filter(Boolean)
	.map((line) => JSON.parse(line) as Row);

describe("native test record data", () => {
	test("both sets are registered, canonical and valid", () => {
		let total = 0;
		for (const name of Object.keys(SETS)) {
			const spec = readRegistry(repoRoot).sets.find((s) => s.name === name);
			expect(spec).toBeDefined();
			if (!spec) continue;
			const { rows: parsed, findings } = validateRowSetFile(repoRoot, spec);
			expect(findings).toEqual([]);
			total += parsed.length;
		}
		expect(total).toBe(rows.length);
	});

	test("a row whose test body ran is in the executed set, and a skipped or unrun row in the other", () => {
		const parse = (name: string) =>
			(setTexts[name] ?? "")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Row);
		for (const row of parse("native-tests-executed")) {
			expect(row.evidence).toBe("executed");
			expect(["passed", "failed", "expected-failure"]).toContain(
				String(row.result),
			);
		}
		for (const row of parse("native-tests-not-executed"))
			expect(["skipped", "not-run"]).toContain(String(row.result));
	});

	test("a skipped reference test names the reason the run gave, in its lane row and its gap row", () => {
		const skipped = rows.filter((r) => r.result === "skipped");
		for (const row of skipped) {
			expect(String(row.reason ?? "").length).toBeGreaterThan(0);
			const gap = rows.find(
				(r) => r.lane === null && r.identifier === row.identifier,
			);
			expect(String(gap?.reason)).toContain(`${row.lane} skipped it`);
		}
	});

	test("the summary holds the digest of each committed set", () => {
		for (const [name, path] of Object.entries(SETS))
			expect(summary.sets[path]).toBe(sha256(setTexts[name] ?? ""));
	});

	test("the record describes the pinned reference app", () => {
		expect(appCommit).toBe(reference.app.commit);
	});

	test("each lane's arguments are its script's at the reference app commit", () => {
		expect(summary.lanes.map((l) => l.name)).toEqual(LANES.map((l) => l.name));
		for (const lane of LANES) {
			const recorded = summary.lanes.find((l) => l.name === lane.name);
			const atCommit = laneInvocations(lane, (p) => {
				const text = gitShow(appCommit, p);
				if (text === null) throw new Error(`${p} missing at the app commit`);
				return text;
			});
			expect(recorded?.invocations.map((i) => i.args)).toEqual(
				atCommit.map((i) => i.args),
			);
		}
	});

	test("every lane executed at least one identifier, or records why it did not run", () => {
		for (const lane of summary.lanes) {
			const executed = rows.filter(
				(r) => r.lane === lane.name && r.evidence === "executed",
			);
			const spec = LANES.find((l) => l.name === lane.name);
			// A lane that shows windows may stay unrun only with that reason.
			if (spec?.blocked || (spec?.desktop && lane.status === "blocked")) {
				expect(lane.status).toBe("blocked");
				expect(executed.length).toBe(0);
				expect(String(lane.blocked_reason).length).toBeGreaterThan(0);
				continue;
			}
			expect({ lane: lane.name, status: lane.status }).toEqual({
				lane: lane.name,
				status: "executed",
			});
			expect(executed.length).toBeGreaterThan(0);
			expect(executed.length).toBe(Number(lane.executed));
		}
	});

	test("an executed row has a result from the run and a not-run row has no lane result", () => {
		for (const row of rows) {
			if (row.evidence === "executed") {
				expect(row.result).not.toBe("not-run");
				if (row.result !== "passed")
					expect(String(row.reason ?? "").length).toBeGreaterThan(0);
			} else {
				expect(row.result).toBe("not-run");
			}
		}
	});

	test("the gap list holds exactly the declared tests no lane ran to completion", () => {
		const executed = new Set(
			rows
				.filter((r) => r.evidence === "executed" && r.result !== "skipped")
				.map((r) => r.identifier),
		);
		const gaps = rows.filter((r) => r.lane === null);
		for (const gap of gaps) expect(executed.has(gap.identifier)).toBe(false);
		const declared = new Set(rows.map((r) => r.identifier));
		expect(declared.size).toBe(summary.counts.declared);
		expect(gaps.length).toBe(summary.counts.not_executed);
		expect(gaps.length + executed.size).toBe(declared.size);
	});
});

describe("every recorded identifier traces to a test source", () => {
	const tracked = new Map<string, string>();
	for (const row of rows) {
		if (row.source_kind === "upstream-mirror") continue;
		const path = String(row.source);
		if (tracked.has(path)) continue;
		const text = gitShow(appCommit, path);
		if (text === null)
			throw new Error(`${path} is not tracked at the app commit`);
		tracked.set(path, text);
	}
	const bases = new Set<string>();
	for (const text of tracked.values()) declaredTests(text, bases);
	const declaredIn = new Map<string, Set<string>>();
	for (const [path, text] of tracked) {
		declaredIn.set(
			path,
			new Set(
				declaredTests(text, new Set(bases)).map((t) => `${t.suite}/${t.test}`),
			),
		);
	}

	test("a tracked row is declared in its overlay file at the reference app commit", () => {
		const missing = rows
			.filter((r) => r.source_kind === "tracked")
			.filter(
				(r) => !declaredIn.get(String(r.source))?.has(`${r.suite}/${r.test}`),
			)
			.map((r) => r.identifier);
		expect(missing).toEqual([]);
	});

	test("a renamed or upstream row carries its reason and an inventory row", () => {
		const bySource = new Map(sourceRows.map((r) => [String(r.path), r]));
		for (const row of rows.filter((r) => r.source_kind !== "tracked")) {
			expect(String(row.source_reason ?? "").length).toBeGreaterThan(0);
			if (row.source_kind === "upstream-mirror") {
				const src = bySource.get(String(row.source));
				expect(src?.root).toBe("mirror");
				expect(["inherited", "patched"]).toContain(String(src?.origin));
				expect(
					((src?.mechanisms ?? []) as string[]).some((m) =>
						m.startsWith("overlay:"),
					),
				).toBe(false);
			}
		}
	});
});

describe("the declaration reader", () => {
	test("names Swift Testing tests by suite path and external labels", () => {
		const source = `
import Testing
@Suite(.serialized)
struct Outer {
    let s = "struct NotASuite { @Test func fake() {} }"
    // @Test func commented() {}
    @Test func plain() {}
    @Test("display", arguments: [1, 2]) func cases(value: Int) {}
    @Test func labels(_ a: Int, b c: String) {}
    struct Inner {
        @Test func nested() async throws {}
    }
}
extension Outer.Inner {
    @Test func inExtension() {}
}`;
		expect(
			declaredTests(source).map((t) => [
				t.framework,
				t.suite,
				t.test,
				t.parameterized,
			]),
		).toEqual([
			["swift-testing", "Outer", "plain()", false],
			["swift-testing", "Outer", "cases(value:)", true],
			["swift-testing", "Outer", "labels(_:b:)", false],
			["swift-testing", "Outer/Inner", "nested()", false],
			["swift-testing", "Outer/Inner", "inExtension()", false],
		]);
	});

	test("finds XCTest methods through a base class declared in another file", () => {
		const bases = new Set<string>();
		declaredTests("class Base: XCTestCase { func helper() {} }", bases);
		const tests = declaredTests(
			`final class Child: Base {
    func testOne() {}
    func testWithArgument(_ x: Int) {}
    func notATest() {}
    class func testClassLevel() {}
}`,
			bases,
		);
		expect(tests.map((t) => [t.framework, t.suite, t.test])).toEqual([
			["xctest", "Child", "testOne()"],
		]);
	});
});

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
												{ nodeType: "Arguments", name: "1", result: "Passed" },
												{ nodeType: "Arguments", name: "2", result: "Passed" },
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

describe("the lane comparison", () => {
	const executedLane = summary.lanes.find((l) => l.status === "executed");
	// The negative controls run on a recorded lane; with no executed lane they
	// run on a two-test record so the comparison is still proven.
	const lane = executedLane?.name ?? "synthetic";
	const recorded = executedLane
		? recordedTests(rowsText, lane)
		: [
				{
					framework: "swift-testing" as const,
					target: "YENTests",
					suite: "S",
					test: "a()",
					identifier: "YENTests/S/a()",
					result: "passed" as const,
					cases: null,
					reason: null,
				},
				{
					framework: "swift-testing" as const,
					target: "YENTests",
					suite: "S",
					test: "b(x:)",
					identifier: "YENTests/S/b(x:)",
					result: "passed" as const,
					cases: 3,
					reason: null,
				},
			];
	const passing = (): LaneCapture => ({
		lane,
		tests: recorded.map((t) => ({ ...t, result: "passed", reason: null })),
	});

	test("a capture that passes every recorded identifier passes", () => {
		const c = compareLane(recorded, passing(), lane);
		expect(comparisonFails(c)).toBe(false);
		expect(report(lane, c, recorded.length).at(-1)).toStartWith("RAN|");
	});

	test("dropping one identifier fails and names it", () => {
		const capture = passing();
		const dropped = capture.tests.splice(0, 1)[0];
		const c = compareLane(recorded, capture, lane);
		expect(c.missing).toEqual([String(dropped?.identifier)]);
		expect(report(lane, c, capture.tests.length)).toContain(
			`FAIL|native-compare|${lane}|missing ${dropped?.identifier}`,
		);
	});

	test("one skipped identifier fails and names it", () => {
		const capture = passing();
		const last = capture.tests[capture.tests.length - 1];
		if (last) last.result = "skipped";
		const c = compareLane(recorded, capture, lane);
		expect(c.skipped).toEqual([String(last?.identifier)]);
		expect(comparisonFails(c)).toBe(true);
	});

	test("one failed identifier fails and names it", () => {
		const capture = passing();
		const first = capture.tests[0];
		if (first) first.result = "failed";
		expect(compareLane(recorded, capture, lane).failed).toEqual([
			String(first?.identifier),
		]);
	});

	test("an empty lane fails", () => {
		const c = compareLane(recorded, { lane, tests: [] }, lane);
		expect(comparisonFails(c)).toBe(true);
		expect(c.problems).toContain(`capture of ${lane} executed no tests`);
	});

	test("a capture of another lane fails", () => {
		const c = compareLane(recorded, { ...passing(), lane: "other" }, lane);
		expect(comparisonFails(c)).toBe(true);
	});

	test("an extra identifier is reported but does not fail", () => {
		const capture = passing();
		capture.tests.push({
			framework: "swift-testing",
			target: "YENTests",
			suite: "New",
			test: "z()",
			identifier: "YENTests/New/z()",
			result: "passed",
			cases: null,
			reason: null,
		});
		const c = compareLane(recorded, capture, lane);
		expect(c.added).toEqual(["YENTests/New/z()"]);
		expect(comparisonFails(c)).toBe(false);
	});

	// The plan lets a native lane pass only with zero skips, so a test the
	// record does not hold must not fail or skip either.
	const unrecorded = (
		result: "failed" | "skipped",
		reason: string,
	): LaneCapture => {
		const capture = passing();
		capture.tests.push({
			framework: "swift-testing",
			target: "YENTests",
			suite: "New",
			test: "z()",
			identifier: "YENTests/New/z()",
			result,
			cases: null,
			reason,
		});
		return capture;
	};

	test("a new test that fails fails the lane and is named", () => {
		const c = compareLane(recorded, unrecorded("failed", "Expectation"), lane);
		expect(c.failed).toEqual(["YENTests/New/z()"]);
		expect(comparisonFails(c)).toBe(true);
	});

	test("a new test that skips fails the lane and is named", () => {
		const c = compareLane(recorded, unrecorded("skipped", "not ready"), lane);
		expect(c.skipped).toEqual(["YENTests/New/z()"]);
		expect(comparisonFails(c)).toBe(true);
	});

	describe("a test the reference run skipped", () => {
		const id = "YENTests/New/z()";
		const skips = new Map([[id, "Microphone not granted"]]);

		test("may skip again for the recorded reason", () => {
			const capture = unrecorded("skipped", "Microphone not granted");
			const c = compareLane(recorded, capture, lane, skips);
			expect(comparisonFails(c)).toBe(false);
			expect(c.added).toEqual([]);
		});

		test("may pass", () => {
			const capture = unrecorded("skipped", "Microphone not granted");
			const last = capture.tests[capture.tests.length - 1];
			if (last) Object.assign(last, { result: "passed", reason: null });
			expect(comparisonFails(compareLane(recorded, capture, lane, skips))).toBe(
				false,
			);
		});

		test("fails when it skips for another reason", () => {
			const capture = unrecorded("skipped", "disabled by a later change");
			const c = compareLane(recorded, capture, lane, skips);
			expect(c.skipped).toEqual([id]);
			expect(comparisonFails(c)).toBe(true);
		});

		test("fails when the lane no longer holds it", () => {
			const c = compareLane(recorded, passing(), lane, skips);
			expect(c.missing).toEqual([id]);
			expect(comparisonFails(c)).toBe(true);
		});
	});

	test("the record names every reference skip of each executed lane with its reason", () => {
		const executed = summary.lanes.filter((l) => l.status === "executed");
		expect(executed.length).toBeGreaterThan(0);
		for (const l of executed) {
			const skips = recordedSkips(
				setTexts["native-tests-not-executed"] ?? "",
				l.name,
			);
			expect(skips.size).toBe(l.counts.skipped ?? 0);
			for (const reason of skips.values()) expect(reason).toBeTruthy();
		}
	});
});

describe("native test dispositions", () => {
	// Every declared test no executed lane ran (a not-executed row with lane
	// null) has one authored disposition: a lane that can run it unattended, a
	// prerequisite a lane cannot give, or its retirement from the rebuilt app.
	const DISPOSITIONS = "rebuild/rows/native-test-dispositions.jsonl";
	const parse = (text: string) =>
		text
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Row);
	const gaps = parse(setTexts["native-tests-not-executed"] ?? "").filter(
		(r) => r.lane === null,
	);
	const authored = parse(readFileSync(join(repoRoot, DISPOSITIONS), "utf8"));
	const copy = () => authored.map((r) => structuredClone(r));
	const problems = (gapRows: Row[], dispositions: Row[]) =>
		dispositionFindings(gapRows, dispositions).map(
			(f) => `${f.where}: ${f.problem}`,
		);
	const laneRow = () => {
		const row = authored.find((r) => r.route === "lane");
		if (!row) throw new Error("no lane disposition");
		return row;
	};

	test("the set is registered, canonical and valid", () => {
		const spec = readRegistry(repoRoot).sets.find(
			(s) => s.name === "native-test-dispositions",
		);
		expect(spec?.file).toBe("rows/native-test-dispositions.jsonl");
		if (!spec) return;
		expect(validateRowSetFile(repoRoot, spec).findings).toEqual([]);
	});

	test("every not-executed identifier has exactly one disposition", () => {
		expect(gaps.length).toBe(summary.counts.not_executed);
		expect(problems(gaps, authored)).toEqual([]);
	});

	test("an identifier with no disposition fails and is named", () => {
		const rows = copy();
		const row = rows[0] as Row;
		const [dropped, ...rest] = row.identifiers as string[];
		row.identifiers = rest;
		expect(problems(gaps, rows)).toContain(`${dropped}: no disposition`);
	});

	test("an identifier with two dispositions fails and is named", () => {
		const rows = copy();
		const [first, second] = rows as [Row, Row];
		const id = (first.identifiers as string[])[0] as string;
		second.identifiers = [...(second.identifiers as string[]), id];
		expect(problems(gaps, rows)).toContain(`${id}: 2 dispositions`);
	});

	test("a lane that does not exist fails", () => {
		const rows = copy();
		const row = rows.find((r) => r.id === laneRow().id) as Row;
		row.lane = "native-nightly";
		expect(problems(gaps, rows)).toContain(
			`${row.id}: lane native-nightly does not exist`,
		);
	});

	test("a lane that cannot run unattended fails", () => {
		const rows = copy();
		const row = rows.find((r) => r.id === laneRow().id) as Row;
		row.lane = "native-ui";
		expect(problems(gaps, rows)).toContain(
			`${row.id}: lane native-ui cannot run unattended`,
		);
	});

	test("an identifier the record does not hold fails", () => {
		const rows = copy();
		const row = rows[0] as Row;
		const extra = `YENTests/${row.suite}/notInTheRecord()`;
		row.identifiers = [...(row.identifiers as string[]), extra];
		expect(problems(gaps, rows)).toContain(
			`${row.id}: ${extra} is not a not-executed identifier of the record`,
		);
	});

	test("a prerequisite without where it runs fails", () => {
		const rows = copy();
		const row = rows.find((r) => r.route === "prerequisite") as Row;
		row.run_at = null;
		expect(problems(gaps, rows)).toContain(
			`${row.id}: prerequisite without run_at`,
		);
	});

	test("an empty record or an empty set fails", () => {
		expect(problems([], authored)).toContain(
			"native-tests-not-executed: no not-executed identifiers",
		);
		expect(problems(gaps, [])).toContain(
			"native-test-dispositions: no dispositions",
		);
	});
});
