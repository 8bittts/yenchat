// Write the native test record (`_docs/16-rebuild.md` -> Native test record)
// from the lane captures 50-native-lanes.ts left in the work directory.
//
// 1. Reads each lane's `xcodebuild` arguments from its script at the
//    reference app commit, and requires the working-tree script to match.
// 2. Declares every test of the YENTests and YENUITests sources: the compiled
//    mirror file is parsed, and the tracked overlay file at the app commit
//    when there is one; an upstream file carries its source-inventory row.
// 3. Writes one row per executed identifier and lane, one per identifier of a
//    lane that did not run (result `not-run`), and one per declared test that
//    no executed lane ran (lane null): the gap a later phase closes or accepts.
// 4. Writes rebuild/native-tests.json with the lanes, counts, receipts and the
//    digest of the row set.
//
// Usage: bun scripts/rebuild/51-native-test-record.ts --work <scratch dir>
//          [--mirror <generated tree>]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { argValue, checkWorkDir, gitShow, REPO_ROOT } from "./lib/host";
import {
	type CapturedTest,
	type Invocation,
	LANES,
	type LaneSpec,
	laneInvocations,
} from "./lib/native-lanes";
import {
	type DeclaredSource,
	type DeclaredTestRow,
	declaredFromSources,
	type SourceRow,
} from "./lib/native-record";
import { rowId, writeChecked } from "./lib/tree";

const EXECUTED = "rebuild/rows/native-tests-executed.jsonl";
const NOT_EXECUTED = "rebuild/rows/native-tests-not-executed.jsonl";
const SUMMARY = "rebuild/native-tests.json";
const SOURCES = "rebuild/rows/source-files.jsonl";
const OWNER = "_docs/09-quality.md";

interface Receipt {
	seconds: number;
	invocations: {
		array: string;
		exit: number | null;
		seconds: number;
		logged_tests: number;
		result_tests: number;
		result_bundle_sha256: string;
	}[];
	operator_state: {
		entries: number;
		digest_before: string;
		digest_after: string;
		changed: string[];
	};
}

function readJsonl(path: string): Row[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

/** The lane's invocations at the app commit; the working tree must agree. */
function invocationsAt(lane: LaneSpec, appCommit: string): Invocation[] {
	const atCommit = laneInvocations(lane, (p) => gitShow(appCommit, p));
	const inTree = laneInvocations(lane, (p) =>
		readFileSync(join(REPO_ROOT, p), "utf8"),
	);
	if (JSON.stringify(atCommit) !== JSON.stringify(inTree))
		throw new Error(`${lane.name}: lane script differs from the app commit`);
	return atCommit;
}

function key(t: { target: string; suite: string; test: string }): string {
	return `${t.target}/${t.suite}/${t.test}`;
}

/** Whether `-only-testing:<entry>` selects a declared test. */
function selects(entry: string, t: DeclaredTestRow): boolean {
	const id = key(t);
	return id === entry || id.startsWith(`${entry}/`);
}

function sourceFields(src: DeclaredSource): Row {
	return {
		source: src.source,
		source_kind: src.source_kind,
		source_reason: src.source_reason,
	};
}

function executedRows(
	lane: string,
	captured: CapturedTest[],
	declared: Map<string, DeclaredTestRow>,
): Row[] {
	return captured.map((t) => {
		const decl = declared.get(t.identifier);
		if (!decl)
			throw new Error(
				`${lane}: ${t.identifier} has no declaration in the sources`,
			);
		return {
			// A skipped test did not run its body, so it joins the not-executed set.
			id: rowId(
				t.result === "skipped" ? "NTD" : "NTV",
				`${lane}|${t.identifier}`,
			),
			owner: OWNER,
			evidence: "executed",
			lane,
			identifier: t.identifier,
			framework: decl.framework,
			target: t.target,
			suite: t.suite,
			test: t.test,
			parameterized: decl.parameterized,
			cases: t.cases,
			result: t.result,
			reason: t.reason,
			compiled: decl.compiled,
			...sourceFields(decl),
		};
	});
}

function notRunRows(
	lane: LaneSpec,
	only: string[],
	declared: DeclaredTestRow[],
	reason: string,
): Row[] {
	const picked = declared.filter((t) =>
		only.length > 0
			? only.some((entry) => selects(entry, t))
			: lane.targets.includes(t.target),
	);
	return picked.map((t) => ({
		id: rowId("NTD", `${lane.name}|${key(t)}`),
		owner: OWNER,
		evidence: "source-inspected",
		lane: lane.name,
		identifier: key(t),
		framework: t.framework,
		target: t.target,
		suite: t.suite,
		test: t.test,
		parameterized: t.parameterized,
		cases: null,
		result: "not-run",
		reason,
		compiled: t.compiled,
		...sourceFields(t),
	}));
}

/** Why each lane that selects an identifier did not execute it. */
function unrunSelections(rows: Row[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const row of rows.filter((r) => !isExecutedResult(r))) {
		const id = String(row.identifier);
		const why =
			row.result === "skipped"
				? `${row.lane} skipped it: ${row.reason}`
				: `${row.lane} did not run`;
		out.set(id, [...(out.get(id) ?? []), why]);
	}
	return out;
}

/** A row whose test body ran: a pass, a failure or an expected failure. */
function isExecutedResult(row: Row): boolean {
	return (
		row.evidence === "executed" &&
		row.result !== "skipped" &&
		row.result !== "not-run"
	);
}

function gapRows(
	declared: DeclaredTestRow[],
	executed: Set<string>,
	unrun: Map<string, string[]>,
): Row[] {
	return declared
		.filter((t) => !executed.has(key(t)))
		.map((t) => ({
			id: rowId("NTD", `none|${key(t)}`),
			owner: OWNER,
			evidence: "source-inspected",
			lane: null,
			identifier: key(t),
			framework: t.framework,
			target: t.target,
			suite: t.suite,
			test: t.test,
			parameterized: t.parameterized,
			cases: null,
			result: "not-run",
			reason: unrun.has(key(t))
				? (unrun.get(key(t)) ?? []).sort().join("; ")
				: "no lane selects it",
			compiled: t.compiled,
			...sourceFields(t),
		}));
}

function tally(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const value = String(row[field]);
		out[value] = (out[value] ?? 0) + 1;
	}
	return out;
}

/**
 * What the window sampler saw of the lane's app host: one line per sample
 * (`<seconds> pid=… layer=… onscreen=…` per window, then
 * `<seconds> frontmost_is_host=…`), taken about every half second.
 */
function windowStats(log: string): Row {
	const shown = new Set<string>();
	const front = new Set<string>();
	const samples = new Set<string>();
	const perSample = new Map<string, number>();
	for (const line of log.split("\n")) {
		const [time = "", ...rest] = line.split(" ");
		if (!time) continue;
		samples.add(time);
		if (rest.includes("frontmost_is_host=true")) front.add(time);
		if (rest.includes("onscreen=true")) {
			shown.add(time);
			perSample.set(time, (perSample.get(time) ?? 0) + 1);
		}
	}
	const half = (n: number) => Math.round(n * 5) / 10;
	return {
		evidence: "executed",
		samples: samples.size,
		seconds_with_onscreen_window: half(shown.size),
		seconds_host_frontmost: half(front.size),
		max_onscreen_windows: Math.max(0, ...perSample.values()),
	};
}

function readWindowStats(work: string, lane: string): Row | null {
	const path = join(work, "logs", `windows-${lane}.log`);
	return existsSync(path) ? windowStats(readFileSync(path, "utf8")) : null;
}

interface LaneOutcome {
	rows: Row[];
	summary: Row;
	executed: string[];
}

function laneOutcome(
	lane: LaneSpec,
	appCommit: string,
	work: string,
	declared: DeclaredTestRow[],
	byKey: Map<string, DeclaredTestRow>,
): LaneOutcome {
	const invocations = invocationsAt(lane, appCommit);
	const only = invocations.flatMap((i) => i.only_testing);
	const duplicates = only.filter((e, i) => only.indexOf(e) !== i);
	const unmatched = only.filter((e) => !declared.some((t) => selects(e, t)));
	const dir = join(work, "lanes", lane.name);
	const base: Row = {
		name: lane.name,
		command: lane.command,
		run_by: lane.run_by,
		targets: lane.targets,
		invocations: invocations.map((i) => ({
			script: i.script,
			array: i.array,
			args: i.args,
			test_runner_env: i.test_runner_env,
		})),
		allowlist_duplicates: duplicates,
		allowlist_unmatched: unmatched,
	};
	const capturePath = join(dir, "capture.json");
	if (lane.blocked || !existsSync(capturePath)) {
		const reason =
			lane.blocked ?? (lane.desktop ? `not run: ${lane.desktop}` : null);
		if (!reason) throw new Error(`${lane.name}: no capture in ${dir}`);
		const rows = notRunRows(lane, only, declared, reason);
		return {
			rows,
			executed: [],
			summary: {
				...base,
				status: "blocked",
				blocked_reason: reason,
				counts: tally(rows, "result"),
			},
		};
	}
	const capture = JSON.parse(readFileSync(capturePath, "utf8")) as {
		tests: CapturedTest[];
	};
	const receipt = JSON.parse(
		readFileSync(join(dir, "receipt.json"), "utf8"),
	) as Receipt;
	if (capture.tests.length === 0)
		throw new Error(`${lane.name}: the capture executed zero tests`);
	if (receipt.operator_state.changed.length > 0)
		throw new Error(`${lane.name}: the run changed operator state`);
	const rows = executedRows(lane.name, capture.tests, byKey);
	return {
		rows,
		executed: rows.filter(isExecutedResult).map((r) => String(r.identifier)),
		summary: {
			...base,
			status: "executed",
			blocked_reason: null,
			counts: tally(rows, "result"),
			executed: rows.length,
			seconds: receipt.seconds,
			host_windows: readWindowStats(work, lane.name),
			receipts: receipt.invocations,
			operator_state: {
				digest_before: receipt.operator_state.digest_before,
				digest_after: receipt.operator_state.digest_after,
				entries: receipt.operator_state.entries,
				changed: receipt.operator_state.changed.length,
			},
		},
	};
}

interface Listing {
	binary_sha256: string;
	generators: string[];
}

function readListing(work: string): Listing | null {
	const path = join(work, "listing", "swift-testing-generators.json");
	return existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as Listing)
		: null;
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const mirror =
		argValue("--mirror") ?? join(REPO_ROOT, "yen-terminal/ghostty");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string } };
	const appCommit = reference.app.commit;
	const listing = readListing(work);
	const declared = declaredFromSources({
		sources: readJsonl(SOURCES) as unknown as SourceRow[],
		readMirror: (p) => readFileSync(join(mirror, p), "utf8"),
		readTracked: (p) => {
			try {
				return gitShow(appCommit, p);
			} catch {
				return null;
			}
		},
		compiled: listing ? new Set(listing.generators) : null,
	});
	const byKey = new Map(declared.map((t) => [key(t), t]));
	if (byKey.size !== declared.length)
		throw new Error("two declarations share one identifier");
	const outcomes = LANES.map((lane) =>
		laneOutcome(lane, appCommit, work, declared, byKey),
	);
	const executed = new Set(outcomes.flatMap((o) => o.executed));
	const laneRows = outcomes.flatMap((o) => o.rows);
	const unrun = unrunSelections(laneRows);
	const gaps = gapRows(declared, executed, unrun);
	const rows = [...laneRows, ...gaps];
	const written: [string, string][] = [
		[EXECUTED, canonicalJsonl(rows.filter(isExecutedResult))],
		[NOT_EXECUTED, canonicalJsonl(rows.filter((r) => !isExecutedResult(r)))],
	];
	for (const [path, text] of written) writeChecked(path, text);
	const notCompiled = declared.filter((t) => t.compiled === false).length;
	writeChecked(
		SUMMARY,
		canonicalJson({
			evidence: "executed",
			script: "scripts/rebuild/51-native-test-record.ts",
			reference: { app_commit: appCommit },
			lanes: outcomes.map((o) => o.summary),
			// Build-only: the @Test generators compiled into YENTests, read with nm.
			compiled_listing: listing
				? {
						evidence: "executed",
						test_binary_sha256: listing.binary_sha256,
						swift_testing_generators: listing.generators.length,
					}
				: null,
			counts: {
				declared: declared.length,
				declared_by_framework: tally(declared as unknown as Row[], "framework"),
				declared_by_target: tally(declared as unknown as Row[], "target"),
				declared_by_source_kind: tally(
					declared as unknown as Row[],
					"source_kind",
				),
				executed_distinct: executed.size,
				not_executed: gaps.length,
				not_selected_by_any_lane: gaps.filter(
					(r) => r.reason === "no lane selects it",
				).length,
				not_compiled: notCompiled,
			},
			sets: Object.fromEntries(
				written.map(([path, text]) => [path, sha256(text)]),
			),
		}),
	);
	console.log(
		`RAN|native-test-record|rows=${rows.length} declared=${declared.length} executed_distinct=${executed.size} not_executed=${gaps.length} lanes=${outcomes
			.map((o) => `${o.summary.name}:${o.summary.status}`)
			.join(",")}`,
	);
}

main();
