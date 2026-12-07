// The throwaway pane against the acceptance budgets (`_docs/16-rebuild.md` →
// Phase 1 exit decision): one `pane-budget-comparison` row (PXD) for every
// pane measurement and every budget row, saying whether the two measure the
// same workload in the same unit by the same method, and the verdict.
//
// Comparability is a reviewed judgment held here; the values, thresholds and
// verdicts are derived from the committed pane record and budget set on every
// run. A pane number taken by another method is never converted.

import type { Finding, Row } from "../../lib/rebuild-data";

export const PXD_ROWS = "rebuild/rows/pane-budget-comparison.jsonl";
export const PXD_RECORD = "rebuild/exit/decision/comparison.json";
export const PXD_OWNER = "_docs/16-rebuild.md";

export const VERDICTS = [
	"fails",
	"inconclusive",
	"not-comparable",
	"pending-operator",
	"within",
] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A budget result needs this many runs before a verdict (`/benchmark`, budget rules). */
export const MIN_RUNS = 5;

/**
 * What the operator runs for a pending runtime budget, from the repository
 * root at an unlocked, idle Mac; the last steps refresh this comparison.
 */
export const OPERATOR_COMMAND =
	'bun scripts/rebuild/83-budget-runtime.ts --work "$(mktemp -d)" && bun scripts/rebuild/89-budget-record.ts && bun scripts/rebuild/74-pane-budget-comparison.ts && bun scripts/rebuild/75-phase1-decision.ts && bun scripts/rebuild/validate.ts';

/** One pane measurement as the pane record holds it. */
export interface PaneMeasurement {
	key: string;
	value: number;
	unit: string;
	source: string;
	runs: number;
}

/** The reviewed judgment for one pane measurement. */
export interface PaneJudgment {
	budget: string | null;
	comparable: boolean;
	reason: string;
}

/** The reviewed judgment for one budget row; `pane` names a pane measurement key. */
export interface BudgetJudgment {
	pane: string | null;
	comparable: boolean;
	reason: string;
}

const BUILD_REASON =
	"The pane recorded one clean swift build of its own package against the prebuilt XCFramework (PXD-pane.clean-build-seconds); no pane run builds the engine, the app, zmx or a helper from source, so no pane number measures this workload.";
const SIZE_REASON =
	"The pane builds no app bundle, DMG, zmx, toolchain or bundled tool; its one size (PXD-pane.executable-bytes) is an executable holding the library and one pane, so no pane number measures this artifact.";
const HISTORY_REASON =
	"The pane has no engine or zmx bump history and no pipeline scripts; its owned lines are terminal host code (PXD-pane.owned-code-lines), so no pane number counts this.";
const RUNTIME_REASON =
	"The reference row is pending, so it has no threshold yet; the budget measures the signed app in a window launched with open -g, and no pane run launches an app or a window, so no pane number in this record uses the budget's method.";

/** Judgments by pane measurement key. A key the pane record gains without one fails. */
export const PANE_JUDGMENTS: Record<string, PaneJudgment> = {
	clean_build_seconds: {
		budget: "BUD-build-cold-app",
		comparable: false,
		reason:
			"The pane times swift build of a 1,101-line package that links the prebuilt XCFramework; the budget times the engine and app built from source by the release build script, so the workloads differ.",
	},
	executable_bytes: {
		budget: "BUD-size-app-executable",
		comparable: false,
		reason:
			"The pane executable holds the library and one pane without the app; the budget is the shipped app executable with the engine statically linked, so the scope differs.",
	},
	headless_peak_rss_bytes: {
		budget: "BUD-memory-after-workload",
		comparable: false,
		reason:
			"The pane reports the peak resident set of a headless run that prints 10,000 lines with no window; the budget reads phys_footprint of the windowed app after a 32 MiB print and 40 keys, so method, workload and unit differ.",
	},
	headless_wall_seconds: {
		budget: null,
		comparable: false,
		reason:
			"No budget times a headless script; this is the wall time of the pane's own 42 checks.",
	},
	load_average_1m: {
		budget: null,
		comparable: false,
		reason:
			"The 1-minute host load at the pane run is a condition of the run, not a measured workload; it shows the run was not on a quiet host.",
	},
	owned_code_lines: {
		budget: "BUD-lines-total",
		comparable: false,
		reason:
			"The pane counts its terminal host and harness lines; the budget counts owned non-product pipeline lines at app.commit (overlay, build and release, vendor and the zmx recipe), so the scope differs.",
	},
	print_10000_lines_per_second: {
		budget: "BUD-scroll-throughput",
		comparable: false,
		reason:
			"The pane prints 10,000 short lines (59,088 bytes) without drawing between reads; the budget cats a 32 MiB file through the app's renderer and reports MiB/s, so workload, method and unit differ and the number is not converted.",
	},
	print_10000_seconds: {
		budget: "BUD-scroll-throughput",
		comparable: false,
		reason:
			"The same 10,000-line headless print as PXD-pane.print-10000-lines-per-second, timed in seconds; the budget's 32 MiB windowed print is another workload.",
	},
	time_spent_minutes: {
		budget: null,
		comparable: false,
		reason:
			"The time spent is checked against the pane's own time box in the decision record; no budget measures it.",
	},
};

/** Judgments by budget ID; a family default covers the rest of a family. */
export const BUDGET_JUDGMENTS: Record<string, BudgetJudgment> = {
	"BUD-build-cold-app": {
		pane: "clean_build_seconds",
		comparable: false,
		reason: PANE_JUDGMENTS.clean_build_seconds?.reason ?? BUILD_REASON,
	},
	"BUD-lines-total": {
		pane: "owned_code_lines",
		comparable: false,
		reason: PANE_JUDGMENTS.owned_code_lines?.reason ?? HISTORY_REASON,
	},
	"BUD-memory-after-workload": {
		pane: "headless_peak_rss_bytes",
		comparable: false,
		reason: `${RUNTIME_REASON} The nearest pane number, PXD-pane.headless-peak-rss-bytes, is a peak resident set, not phys_footprint.`,
	},
	"BUD-scroll-throughput": {
		pane: "print_10000_lines_per_second",
		comparable: false,
		reason: `${RUNTIME_REASON} The nearest pane number, PXD-pane.print-10000-lines-per-second, prints 59,088 bytes without drawing.`,
	},
	"BUD-size-app-executable": {
		pane: "executable_bytes",
		comparable: false,
		reason: PANE_JUDGMENTS.executable_bytes?.reason ?? SIZE_REASON,
	},
};

export const FAMILY_JUDGMENTS: Record<string, BudgetJudgment> = {
	build: { pane: null, comparable: false, reason: BUILD_REASON },
	history: { pane: null, comparable: false, reason: HISTORY_REASON },
	runtime: { pane: null, comparable: false, reason: RUNTIME_REASON },
	sizes: { pane: null, comparable: false, reason: SIZE_REASON },
};

/** The measurements of the committed pane record, one per reported number. */
export function paneMeasurements(
	pane: Record<string, unknown>,
): PaneMeasurement[] {
	const out: PaneMeasurement[] = [];
	const measurements = (pane.measurements ?? {}) as Record<string, unknown>;
	for (const [key, value] of Object.entries(measurements)) {
		if (typeof value !== "number") continue;
		out.push({
			key,
			value,
			unit: unitOf(key),
			source: `rebuild/pane.json measurements.${key}`,
			runs: 1,
		});
	}
	const owned = pane.owned_code as { total?: unknown } | undefined;
	if (typeof owned?.total === "number") {
		out.push({
			key: "owned_code_lines",
			value: owned.total,
			unit: "lines",
			source: "rebuild/pane.json owned_code.total",
			runs: 1,
		});
	}
	const time = pane.time as { spent_minutes?: unknown } | undefined;
	if (typeof time?.spent_minutes === "number") {
		out.push({
			key: "time_spent_minutes",
			value: time.spent_minutes,
			unit: "minutes",
			source: "rebuild/pane.json time.spent_minutes",
			runs: 1,
		});
	}
	return out;
}

function unitOf(key: string): string {
	if (key.endsWith("_bytes")) return "bytes";
	if (key.endsWith("_per_second")) return "lines per second";
	if (key.endsWith("_seconds")) return "seconds";
	if (key.startsWith("load_average")) return "load";
	return "count";
}

export function paneId(key: string): string {
	return `PXD-pane.${key.replaceAll("_", "-")}`;
}

export function budgetId(budget: string): string {
	return `PXD-budget.${budget.replace(/^BUD-/, "")}`;
}

/**
 * The verdict of a comparable pair: a threshold decides only when the
 * reference row is measured with a threshold and the pane value has the
 * run count a budget needs.
 */
export function comparableVerdict(input: {
	paneValue: number | null;
	paneRuns: number;
	reference: Row;
}): { verdict: Verdict; missing: string[] } {
	const missing: string[] = [];
	if (input.reference.status !== "measured") {
		missing.push(`${input.reference.id} is ${input.reference.status}`);
	}
	if (typeof input.reference.stop_threshold !== "number") {
		missing.push(`${input.reference.id} has no stop threshold`);
	}
	if (input.paneValue === null) missing.push("no pane value");
	if (input.paneRuns < MIN_RUNS) {
		missing.push(`${input.paneRuns} pane run(s), fewer than ${MIN_RUNS}`);
	}
	if (missing.length > 0) return { verdict: "inconclusive", missing };
	return {
		verdict: breaks(
			Number(input.paneValue),
			Number(input.reference.stop_threshold),
			String(input.reference.direction),
		)
			? "fails"
			: "within",
		missing,
	};
}

/** True when a value is past a stop threshold for the metric's direction. */
export function breaks(
	value: number,
	threshold: number,
	direction: string,
): boolean {
	return direction === "higher" ? value < threshold : value > threshold;
}

function paneRow(m: PaneMeasurement, budgets: Map<string, Row>): Row {
	const judgment = PANE_JUDGMENTS[m.key];
	const reference = judgment?.budget ? budgets.get(judgment.budget) : undefined;
	return {
		budget: judgment?.budget ?? null,
		comparable: judgment?.comparable ?? false,
		direction: reference?.direction ?? null,
		evidence: "source-inspected",
		id: paneId(m.key),
		missing: [],
		operator_command: null,
		owner: PXD_OWNER,
		pane_measurement: m.key,
		pane_runs: m.runs,
		pane_source: m.source,
		pane_unit: m.unit,
		pane_value: m.value,
		reason: judgment?.reason ?? "",
		reference_status: reference?.status ?? null,
		reference_unit: reference?.unit ?? null,
		reference_value: reference?.median ?? null,
		stop_threshold: reference?.stop_threshold ?? null,
		subject: "pane-measurement",
		verdict: "not-comparable",
	};
}

function budgetJudgment(row: Row): BudgetJudgment | undefined {
	return (
		BUDGET_JUDGMENTS[String(row.id)] ?? FAMILY_JUDGMENTS[String(row.family)]
	);
}

function budgetBase(
	row: Row,
	judgment: BudgetJudgment | undefined,
	m: PaneMeasurement | undefined,
): Row {
	const pending = row.status === "pending";
	return {
		budget: String(row.id),
		comparable: judgment?.comparable ?? false,
		direction: row.direction ?? null,
		evidence: pending ? "unverified" : "source-inspected",
		id: budgetId(String(row.id)),
		missing: [],
		operator_command: pending ? OPERATOR_COMMAND : null,
		owner: PXD_OWNER,
		pane_measurement: judgment?.pane ?? null,
		pane_runs: m?.runs ?? null,
		pane_source: m?.source ?? null,
		pane_unit: m?.unit ?? null,
		pane_value: m?.value ?? null,
		reason: judgment?.reason ?? "",
		reference_status: row.status,
		reference_unit: row.unit,
		reference_value: row.median ?? null,
		stop_threshold: row.stop_threshold ?? null,
		subject: "budget",
		verdict: pending ? "pending-operator" : "not-comparable",
	};
}

function budgetRow(row: Row, pane: Map<string, PaneMeasurement>): Row {
	const judgment = budgetJudgment(row);
	const m = judgment?.pane ? pane.get(judgment.pane) : undefined;
	const base = budgetBase(row, judgment, m);
	if (base.verdict === "pending-operator" || !base.comparable) return base;
	const result = comparableVerdict({
		paneValue: m?.value ?? null,
		paneRuns: m?.runs ?? 0,
		reference: row,
	});
	return {
		...base,
		evidence: result.verdict === "inconclusive" ? "unverified" : "executed",
		missing: result.missing,
		verdict: result.verdict,
	};
}

/** Every PXD row, derived from the pane record and the budget set. */
export function comparisonRows(
	pane: Record<string, unknown>,
	budgets: Row[],
): Row[] {
	const byId = new Map(budgets.map((row) => [String(row.id), row]));
	const measurements = paneMeasurements(pane);
	const byKey = new Map(measurements.map((m) => [m.key, m]));
	return [
		...measurements.map((m) => paneRow(m, byId)),
		...budgets.map((row) => budgetRow(row, byKey)),
	];
}

function paneJudgmentFindings(keys: Set<string>, ids: Set<string>): Finding[] {
	const findings: Finding[] = [...keys]
		.filter((key) => !PANE_JUDGMENTS[key])
		.map((key) => ({
			where: paneId(key),
			problem: "no comparability judgment",
		}));
	for (const [key, judgment] of Object.entries(PANE_JUDGMENTS)) {
		const where = paneId(key);
		if (!keys.has(key)) {
			findings.push({
				where,
				problem: "judges a pane measurement the record lacks",
			});
		}
		if (judgment.budget && !ids.has(judgment.budget)) {
			findings.push({
				where,
				problem: `names unknown budget ${judgment.budget}`,
			});
		}
	}
	return findings;
}

function budgetJudgmentFindings(
	budgets: Row[],
	keys: Set<string>,
	ids: Set<string>,
): Finding[] {
	const findings: Finding[] = budgets
		.filter((row) => !budgetJudgment(row))
		.map((row) => ({
			where: budgetId(String(row.id)),
			problem: "no comparability judgment",
		}));
	for (const [id, judgment] of Object.entries(BUDGET_JUDGMENTS)) {
		const where = budgetId(id);
		if (!ids.has(id))
			findings.push({ where, problem: "judges an unknown budget" });
		if (judgment.pane && !keys.has(judgment.pane)) {
			findings.push({
				where,
				problem: `names unknown pane measurement ${judgment.pane}`,
			});
		}
	}
	return findings;
}

function judgmentFindings(
	pane: Record<string, unknown>,
	budgets: Row[],
): Finding[] {
	const keys = new Set(paneMeasurements(pane).map((m) => m.key));
	const ids = new Set(budgets.map((row) => String(row.id)));
	const findings = [
		...paneJudgmentFindings(keys, ids),
		...budgetJudgmentFindings(budgets, keys, ids),
	];
	if (keys.size === 0)
		findings.push({ where: "pane", problem: "no pane measurements" });
	if (budgets.length === 0)
		findings.push({ where: "budgets", problem: "no budget rows" });
	return findings;
}

/** A row's verdict must follow from its own fields. */
export function rowFindings(row: Row): Finding[] {
	const where = String(row.id);
	const findings: Finding[] = [];
	const verdict = String(row.verdict);
	if (!(VERDICTS as readonly string[]).includes(verdict)) {
		return [{ where, problem: `unknown verdict ${verdict}` }];
	}
	if (String(row.reason ?? "").trim().length < 20) {
		findings.push({ where, problem: "no reason" });
	}
	if (verdict === "pending-operator" && !row.operator_command) {
		findings.push({
			where,
			problem: "pending-operator without the operator's command",
		});
	}
	if (verdict === "inconclusive" && (row.missing as string[]).length === 0) {
		findings.push({ where, problem: "inconclusive without the missing fact" });
	}
	if (
		(verdict === "within" || verdict === "fails") &&
		row.comparable !== true
	) {
		findings.push({
			where,
			problem: `${verdict} on a pair that is not comparable`,
		});
	}
	if (verdict === "not-comparable" && row.comparable !== false) {
		findings.push({ where, problem: "not-comparable on a comparable pair" });
	}
	findings.push(...thresholdFindings(row));
	return findings;
}

function thresholdFindings(row: Row): Finding[] {
	const verdict = String(row.verdict);
	if (verdict !== "within" && verdict !== "fails") return [];
	const where = String(row.id);
	if (
		typeof row.pane_value !== "number" ||
		typeof row.stop_threshold !== "number"
	) {
		return [
			{
				where,
				problem: `${verdict} without a pane value and a stop threshold`,
			},
		];
	}
	if (Number(row.pane_runs) < MIN_RUNS) {
		return [
			{ where, problem: `${verdict} on fewer than ${MIN_RUNS} pane runs` },
		];
	}
	const broken = breaks(
		row.pane_value,
		row.stop_threshold,
		String(row.direction),
	);
	if (verdict === "within" && broken) {
		return [
			{
				where,
				problem: `within, but ${row.pane_value} is past the stop threshold ${row.stop_threshold}`,
			},
		];
	}
	if (verdict === "fails" && !broken) {
		return [
			{
				where,
				problem: `fails, but ${row.pane_value} is inside the stop threshold ${row.stop_threshold}`,
			},
		];
	}
	return [];
}

/** Every finding of a derived or committed comparison. */
export function comparisonFindings(
	pane: Record<string, unknown>,
	budgets: Row[],
	rows: Row[],
): Finding[] {
	return [...judgmentFindings(pane, budgets), ...rows.flatMap(rowFindings)];
}

/** Counts of the rows by verdict, every verdict listed. */
export function verdictCounts(rows: Row[]): Record<string, number> {
	const counts: Record<string, number> = Object.fromEntries(
		VERDICTS.map((v) => [v, 0]),
	);
	for (const row of rows)
		counts[String(row.verdict)] = (counts[String(row.verdict)] ?? 0) + 1;
	return counts;
}
