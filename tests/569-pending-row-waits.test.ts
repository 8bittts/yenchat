import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	exemptionWrite,
	laneSuites,
	nativeRecord,
	RETIRED,
	RULINGS,
	type Ruling,
	rowWaitFindings,
	ruled,
	runWaits,
	testFindings,
	waitFindings,
	waitRows,
	waitWrites,
} from "../scripts/rebuild/lib/row-waits";

// A pending acceptance row must say what ends it: a run that exists, a native
// suite that a lane runs, or a person with the step. A row that waits for
// nothing nameable stays pending for ever, and hides a feature nobody checked.

const root = join(import.meta.dir, "..");
const writes = waitWrites(root);
const rows = writes.flatMap((w) => w.rows);
const lanes = laneSuites(root);
const row: Row = {
	id: "EWS-example",
	status: "pending",
	check: "automated",
	candidate_evidence: null,
	notes: null,
};

describe("the committed rows", () => {
	test("are what the table gives", () => {
		for (const { path, text } of [...writes, exemptionWrite(root)])
			expect(readFileSync(join(root, path), "utf8") === text, path).toBe(true);
	});

	test("each pending row names a run, a lane suite or a person, and no other row does", () => {
		expect(rowWaitFindings(rows, root)).toEqual([]);
		const pending = rows.filter((r) => r.status === "pending");
		expect(pending.length).toBeGreaterThan(0);
		expect(pending.filter((r) => !Array.isArray(r.waits_for))).toEqual([]);
		expect(
			rows.filter((r) => r.status !== "pending" && "waits_for" in r),
		).toEqual([]);
	});

	test("no row of the table is measured against the old release", () => {
		const old = rows
			.filter((r) => String(r.id) in RULINGS)
			.filter((r) =>
				/\breference\b|tools base|1\.313/.test(
					`${r.contract} ${r.fixture} ${r.expected}`,
				),
			);
		expect(old.map((r) => r.id)).toEqual([]);
	});
});

describe("a wait that nothing can end is a finding", () => {
	test.each([
		["suite NoSuchTests", "no native lane runs NoSuchTests"],
		[
			"run scripts/rebuild/no-such.ts",
			"scripts/rebuild/no-such.ts does not exist",
		],
		[
			"run scripts/rebuild/119-guest-tests.ts --run gt-nothing",
			"no plan is named gt-nothing",
		],
		["person: look", '"person: look" is no run, suite or person'],
		["the tools base", '"the tools base" is no run, suite or person'],
	])("%s", (wait, finding) => {
		expect(waitFindings(wait, root, lanes)).toEqual([finding]);
	});

	test("and so is a pending row with no wait, or an automated one left to a person", () => {
		const own = (r: Row) =>
			rowWaitFindings([...rows, r], root).filter((f) =>
				f.includes(row.id as string),
			);
		expect(own({ ...row, waits_for: [] })).toEqual([
			"EWS-example: pending and waits for nothing",
		]);
		expect(own({ ...row, waits_for: ["person"] })).toEqual([
			"EWS-example: automated, but only a person can judge it",
		]);
	});

	test("a ruling whose row is gone, and a cited test that is gone, are findings", () => {
		const gone = String(rows.find((r) => r.id === "EWS-smoke")?.id);
		expect(
			rowWaitFindings(
				rows.filter((r) => r.id !== gone),
				root,
			),
		).toEqual(["EWS-smoke: a ruling for no row"]);
		expect(
			testFindings(
				{
					tests: {
						"tests/569-pending-row-waits.test.ts": [["no", "such"].join(" ")],
					},
				},
				root,
			),
		).toHaveLength(1);
	});
});

test("a retired row is deleted, and no other table still judges it", () => {
	const old = Object.keys(RETIRED).map((id) => ({ ...row, id }));
	expect(old.length).toBeGreaterThan(0);
	expect(waitRows(old, null)).toEqual([]);
	const judged = { ...RULINGS, ...runWaits() };
	expect(old.filter((r) => r.id in judged)).toEqual([]);
});

describe("the outcome of a ruling", () => {
	const ruling: Ruling = {
		tests: { "tests/a.test.ts": ["it holds"] },
		waits: ["suite ATests", "suite BTests"],
	};
	const capture = (result: "passed" | "failed") => ({
		lane: "native-fast",
		tests: [
			{ suite: "ATests", result: "passed" as const },
			{ suite: "BTests", result: "passed" as const },
			{ suite: "BTests", result },
		],
	});

	test("a row passes only when no wait is left", () => {
		expect(ruled(row, ruling, null)).toMatchObject({
			status: "pending",
			candidate_evidence: null,
			waits_for: ["suite ATests", "suite BTests"],
		});
		const half = nativeRecord("a".repeat(40), [capture("failed")]);
		expect(half.suites).toEqual({ ATests: 1 });
		expect(ruled(row, ruling, half)).toMatchObject({
			status: "pending",
			waits_for: ["suite BTests"],
		});
		const all = nativeRecord("a".repeat(40), [capture("passed")]);
		const passed = ruled({ ...row, waits_for: ["person"] }, ruling, all);
		expect(passed).toMatchObject({
			status: "pass",
			candidate_evidence: "tests/a.test.ts, rebuild/native-lanes.json",
		});
		expect(passed).not.toHaveProperty("waits_for");
	});

	test("a person's half keeps the row pending after the suites passed", () => {
		const both: Ruling = { waits: ["suite ATests", "person"] };
		const all = nativeRecord("a".repeat(40), [capture("passed")]);
		expect(ruled(row, both, all)).toMatchObject({
			status: "pending",
			waits_for: ["person"],
		});
	});

	test("each guest row names its run and its control", () => {
		expect(runWaits()["ESS-attach-exit-status"]).toEqual([
			"run scripts/rebuild/119-guest-tests.ts --run gt-candidate",
			"run scripts/rebuild/119-guest-tests.ts --run gt-control",
		]);
	});
});
