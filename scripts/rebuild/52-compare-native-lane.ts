// Compare a later run of one native lane with the reference record
// (`_docs/16-rebuild.md` -> Native test record). The capture is the
// `capture.json` that 50-native-lanes.ts writes. The run fails when any
// executed identifier the record holds for that lane is missing, skipped,
// failed or ran fewer parameterized cases, and when the capture is empty or
// names another lane. A test the reference run skipped must be present and
// pass or skip for the recorded reason. A test the record does not hold may
// pass; it fails the lane when it fails or skips. Each finding is printed on
// its own FAIL line.
//
// Usage: bun scripts/rebuild/52-compare-native-lane.ts --lane <name> --result <capture.json>
//          [--rows <native-tests-executed.jsonl>] [--skip-rows <native-tests-not-executed.jsonl>]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	type CapturedTest,
	type Comparison,
	compareLane,
	comparisonFails,
	type LaneCapture,
} from "./lib/native-lanes";

const ROWS = "rebuild/rows/native-tests-executed.jsonl";
const SKIP_ROWS = "rebuild/rows/native-tests-not-executed.jsonl";

/** The executed identifiers the record holds for one lane. */
export function recordedTests(rowsText: string, lane: string): CapturedTest[] {
	return rowsText
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((row) => row.lane === lane && row.evidence === "executed")
		.map((row) => ({
			framework: row.framework as CapturedTest["framework"],
			target: String(row.target),
			suite: String(row.suite),
			test: String(row.test),
			identifier: String(row.identifier),
			result: row.result as CapturedTest["result"],
			cases: (row.cases as number | null) ?? null,
			reason: (row.reason as string | null) ?? null,
		}));
}

/** The identifiers the reference run of one lane skipped, with each reason. */
export function recordedSkips(
	rowsText: string,
	lane: string,
): Map<string, string | null> {
	return new Map(
		rowsText
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Record<string, unknown>)
			.filter((row) => row.lane === lane && row.result === "skipped")
			.map((row) => [
				String(row.identifier),
				(row.reason as string | null) ?? null,
			]),
	);
}

export function report(
	lane: string,
	c: Comparison,
	candidate: number,
): string[] {
	const lines: string[] = [];
	for (const p of c.problems) lines.push(`FAIL|native-compare|${lane}|${p}`);
	for (const [label, list] of [
		["missing", c.missing],
		["skipped", c.skipped],
		["failed", c.failed],
		["fewer-cases", c.fewer_cases],
	] as const)
		for (const id of list)
			lines.push(`FAIL|native-compare|${lane}|${label} ${id}`);
	lines.push(
		`${comparisonFails(c) ? "FAIL" : "RAN"}|native-compare|lane=${lane} candidate=${candidate} missing=${c.missing.length} skipped=${c.skipped.length} failed=${c.failed.length} fewer_cases=${c.fewer_cases.length} added=${c.added.length} problems=${c.problems.length}`,
	);
	return lines;
}

function main(): void {
	const lane = argValue("--lane");
	const result = argValue("--result");
	if (!lane || !result)
		throw new Error("--lane <name> and --result <capture.json> are required");
	const rowsPath = argValue("--rows") ?? join(REPO_ROOT, ROWS);
	const skipRowsPath = argValue("--skip-rows") ?? join(REPO_ROOT, SKIP_ROWS);
	const recorded = recordedTests(readFileSync(rowsPath, "utf8"), lane);
	const skips = recordedSkips(readFileSync(skipRowsPath, "utf8"), lane);
	const candidate = JSON.parse(readFileSync(result, "utf8")) as LaneCapture;
	const comparison = compareLane(recorded, candidate, lane, skips);
	for (const line of report(lane, comparison, candidate.tests?.length ?? 0))
		console.log(line);
	process.exit(comparisonFails(comparison) ? 1 : 0);
}

if (import.meta.main) main();
