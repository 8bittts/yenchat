// The throwaway pane against the acceptance budgets (`_docs/16-rebuild.md` →
// Phase 1 exit decision): one PXD row per pane measurement in rebuild/pane.json
// and per BUD row, with comparability, values, stop threshold and verdict,
// and a record with the counts by verdict.
//
// It fails closed when a pane measurement or a budget row has no reviewed
// comparability judgment, when a judgment names a measurement or budget that
// does not exist, and when a row's verdict does not follow from its values.
//
// Usage: bun scripts/rebuild/74-pane-budget-comparison.ts [--check]
// Prints RAN|pane-budget-comparison|rows=<n> within=<n> fails=<n> inconclusive=<n> not-comparable=<n> pending-operator=<n> findings=0 stale=0.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { setRows, writeOrCheck } from "./lib/exit-data";
import {
	comparisonFindings,
	comparisonRows,
	MIN_RUNS,
	OPERATOR_COMMAND,
	PXD_RECORD,
	PXD_ROWS,
	verdictCounts,
} from "./lib/exit-decision";
import { REPO_ROOT } from "./lib/host";
import { PANE_RECORD } from "./lib/pane";

const BUDGET_SET = "rebuild/rows/budgets.jsonl";

export interface ComparisonData {
	pane: Record<string, unknown>;
	paneText: string;
	budgets: Row[];
	budgetsText: string;
}

export function readComparisonData(root: string): ComparisonData {
	const paneText = readFileSync(join(root, PANE_RECORD), "utf8");
	return {
		pane: JSON.parse(paneText) as Record<string, unknown>,
		paneText,
		budgets: setRows(root, "budgets"),
		budgetsText: readFileSync(join(root, BUDGET_SET), "utf8"),
	};
}

export function comparisonOutput(data: ComparisonData): {
	rows: Row[];
	rowsText: string;
	recordText: string;
} {
	const rows = comparisonRows(data.pane, data.budgets);
	const rowsText = canonicalJsonl(rows);
	const record = {
		counts: {
			budget_rows: rows.filter((row) => row.subject === "budget").length,
			by_verdict: verdictCounts(rows),
			comparable: rows.filter((row) => row.comparable === true).length,
			pane_measurements: rows.filter(
				(row) => row.subject === "pane-measurement",
			).length,
			rows: rows.length,
		},
		definitions: {
			comparable:
				"The pane number and the budget measure the same workload, in the same unit, by the same method; a number taken by another method is never converted.",
			verdict: `within or fails compare the pane value with the budget's stop threshold and need ${MIN_RUNS} pane runs and a measured reference row; inconclusive names the missing fact; not-comparable gives the reason; pending-operator names the command the operator runs.`,
		},
		inputs: {
			budgets_sha256: sha256(data.budgetsText),
			pane_record_sha256: sha256(data.paneText),
		},
		operator_command: OPERATOR_COMMAND,
		pane_provisional:
			(data.pane.measurements as { provisional?: unknown } | undefined)
				?.provisional ?? null,
		set_digest: sha256(rowsText),
	};
	return { rows, rowsText, recordText: canonicalJson(record) };
}

function main(): void {
	const check = process.argv.includes("--check");
	const data = readComparisonData(REPO_ROOT);
	const output = comparisonOutput(data);
	const findings = comparisonFindings(data.pane, data.budgets, output.rows);
	for (const finding of findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const stale =
		findings.length > 0
			? 0
			: writeOrCheck(
					REPO_ROOT,
					[
						[PXD_ROWS, output.rowsText],
						[PXD_RECORD, output.recordText],
					],
					check,
				);
	const c = verdictCounts(output.rows);
	const receipt = `rows=${output.rows.length} within=${c.within} fails=${c.fails} inconclusive=${c.inconclusive} not-comparable=${c["not-comparable"]} pending-operator=${c["pending-operator"]} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|pane-budget-comparison|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|pane-budget-comparison|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
