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
// `--dispositions` checks the authored native-test-dispositions set instead:
// every declared test no executed lane ran (a not-executed row with lane null)
// has exactly one disposition, a lane route names a lane that runs
// unattended, a prerequisite says where it runs, a retirement names its
// evidence, and no disposition names an identifier the record does not hold.
//
// Usage: bun scripts/rebuild/52-compare-native-lane.ts --lane <name> --result <capture.json>
//          [--rows <native-tests-executed.jsonl>] [--skip-rows <native-tests-not-executed.jsonl>]
//        bun scripts/rebuild/52-compare-native-lane.ts --dispositions

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Row } from "../lib/rebuild-data";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	type CapturedTest,
	type Comparison,
	compareLane,
	comparisonFails,
	LANES,
	type LaneCapture,
	type LaneSpec,
} from "./lib/native-lanes";
import { rowId } from "./lib/tree";

const ROWS = "rebuild/rows/native-tests-executed.jsonl";
const SKIP_ROWS = "rebuild/rows/native-tests-not-executed.jsonl";
const DISPOSITIONS = "rebuild/rows/native-test-dispositions.jsonl";
/** Where a test with a prerequisite runs. */
export const RUN_AT = ["signed-verify-copy", "by-hand", "hardware-check"];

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

function isText(value: unknown): boolean {
	return typeof value === "string" && value.trim().length > 0;
}

/** What a route requires of the fields that only it may set. */
function routeFieldFindings(row: Row, lanes: LaneSpec[]): string[] {
	switch (row.route) {
		case "lane": {
			const lane = lanes.find((l) => l.name === row.lane);
			if (!lane) return [`lane ${row.lane} does not exist`];
			return lane.blocked ? [`lane ${row.lane} cannot run unattended`] : [];
		}
		case "prerequisite":
			return [
				...(isText(row.prerequisite)
					? []
					: ["prerequisite route without a prerequisite"]),
				...(RUN_AT.includes(String(row.run_at))
					? []
					: ["prerequisite without run_at"]),
			];
		case "retired":
			return isText(row.retired_by) ? [] : ["retired route without retired_by"];
		default:
			return [`unknown route ${JSON.stringify(row.route)}`];
	}
}

/** What one disposition row's route requires of its other fields. */
function routeFindings(row: Row, lanes: LaneSpec[]): string[] {
	const out = routeFieldFindings(row, lanes);
	if (row.route !== "lane" && row.lane !== null)
		out.push("lane outside a lane route");
	if (
		row.route !== "prerequisite" &&
		(row.prerequisite !== null || row.run_at !== null)
	)
		out.push("prerequisite fields outside a prerequisite route");
	if (row.route !== "retired" && row.retired_by !== null)
		out.push("retired_by outside a retired route");
	if (!isText(row.reason)) out.push("no reason");
	return out;
}

/** One disposition row's own problems; counts each identifier it holds. */
function dispositionRowFindings(
	row: Row,
	gaps: Map<string, Row>,
	lanes: LaneSpec[],
	count: Map<string, number>,
): string[] {
	const out = routeFindings(row, lanes);
	if (row.id !== rowId("NTP", String(row.suite)))
		out.push("id is not the suite's");
	const ids = Array.isArray(row.identifiers)
		? (row.identifiers as string[])
		: [];
	if (ids.length === 0) out.push("no identifiers");
	for (const id of ids) {
		count.set(id, (count.get(id) ?? 0) + 1);
		const gap = gaps.get(id);
		if (!gap) out.push(`${id} is not a not-executed identifier of the record`);
		else if (gap.suite !== row.suite || gap.source !== row.source)
			out.push(`${id} is not of suite ${row.suite} in ${row.source}`);
	}
	return out;
}

/**
 * Each declared test no executed lane ran must have exactly one disposition,
 * and each disposition must hold only such tests, all of one suite and source.
 */
export function dispositionFindings(
	gapRows: Row[],
	dispositions: Row[],
	lanes: LaneSpec[] = LANES,
): Finding[] {
	const findings: Finding[] = [];
	if (gapRows.length === 0)
		findings.push({
			where: "native-tests-not-executed",
			problem: "no not-executed identifiers",
		});
	if (dispositions.length === 0)
		findings.push({
			where: "native-test-dispositions",
			problem: "no dispositions",
		});
	const gaps = new Map(gapRows.map((r) => [String(r.identifier), r]));
	const count = new Map<string, number>();
	for (const row of dispositions)
		for (const problem of dispositionRowFindings(row, gaps, lanes, count))
			findings.push({ where: String(row.id), problem });
	for (const id of gaps.keys()) {
		const n = count.get(id) ?? 0;
		if (n === 0) findings.push({ where: id, problem: "no disposition" });
		else if (n > 1) findings.push({ where: id, problem: `${n} dispositions` });
	}
	return findings;
}

function readRows(path: string): Row[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

function checkDispositions(): void {
	const gaps = readRows(SKIP_ROWS).filter((r) => r.lane === null);
	const rows = readRows(DISPOSITIONS);
	const findings = dispositionFindings(gaps, rows);
	for (const f of findings)
		console.log(`FAIL|native-dispositions|${f.where}: ${f.problem}`);
	const routes = ["lane", "prerequisite", "retired"].map(
		(route) =>
			`${route}=${rows
				.filter((r) => r.route === route)
				.reduce((n, r) => n + (r.identifiers as string[]).length, 0)}`,
	);
	console.log(
		`${findings.length > 0 ? "FAIL" : "RAN"}|native-dispositions|identifiers=${gaps.length} rows=${rows.length} ${routes.join(" ")} findings=${findings.length}`,
	);
	process.exit(findings.length > 0 ? 1 : 0);
}

function main(): void {
	if (process.argv.includes("--dispositions")) {
		checkDispositions();
		return;
	}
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
