// The Phase 1 stop decision as data (`_docs/16-rebuild.md` → Phase 1 exit
// decision): the plan's rule, each input row it reads (the PXD verdicts, the
// pane capabilities with their CAP assignments, the adapter tradeoff lines),
// and the outcome computed from the rows: stop, continue, or undecided with
// the exact rows that hold it.
//
// It fails closed when the record says continue while a comparable threshold
// fails, says stop or continue while a row it needs is pending, or differs
// from the outcome the rows give.
//
// Usage: bun scripts/rebuild/75-phase1-decision.ts [--check]
// Prints RAN|phase1-decision|outcome=<continue|stop|undecided> stop_rows=<n> undecided_rows=<n> works=<n> not_working=<n> findings=0 stale=0.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { PXD_ROWS, verdictCounts } from "./lib/exit-decision";
import {
	capabilityInputs,
	DECISION_RECORD,
	DEFINITIONS,
	type DecisionInputs,
	decide,
	decisionFindings,
	RULE,
} from "./lib/exit-decision-outcome";
import { REPO_ROOT } from "./lib/host";
import { CAPABILITY_SET, PANE_RECORD } from "./lib/pane";

const TRADEOFF = "rebuild/adapter/tradeoff.json";
const CAP_SET = "rebuild/rows/capability-assignments.jsonl";

export interface DecisionData extends DecisionInputs {
	texts: Record<string, string>;
	tradeoff: Record<string, unknown>;
	pane: Record<string, unknown>;
}

export function readDecisionData(root: string): DecisionData {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	const texts = {
		capabilities: read(`rebuild/${CAPABILITY_SET}`),
		assignments: read(CAP_SET),
		comparison: read(PXD_ROWS),
		pane: read(PANE_RECORD),
		tradeoff: read(TRADEOFF),
	};
	return {
		comparison: setRows(root, "pane-budget-comparison"),
		capabilities: setRows(root, "pane-capabilities"),
		assignments: setRows(root, "capability-assignments"),
		texts,
		tradeoff: JSON.parse(texts.tradeoff) as Record<string, unknown>,
		pane: JSON.parse(texts.pane) as Record<string, unknown>,
	};
}

function tradeoffInput(
	tradeoff: Record<string, unknown>,
): Record<string, unknown> {
	const replaces = tradeoff.direct_vt_replaces as Record<string, unknown>;
	const host = tradeoff.extracted_host as Record<string, unknown>;
	return {
		direct_vt_replaces_macos_lines: replaces.macos_estimate_total,
		direct_vt_replaces_by_source: replaces.macos_estimate_by_recommended_source,
		direction: tradeoff.direction,
		evidence: tradeoff.evidence,
		extracted_host_owned_lines: host.total,
		pane_facts: (
			tradeoff.pane_facts as { capability: string; settled_by: string }[]
		).map((fact) => ({
			capability: fact.capability,
			settled_by: fact.settled_by,
		})),
		role: "context: the tradeoff counts code size, not a budget, so the rule does not read it as a threshold",
	};
}

export function decisionOutput(data: DecisionData): string {
	const decision = decide(data);
	const time = data.pane.time as { box_minutes: number; spent_minutes: number };
	const record = {
		capabilities: {
			...capabilityInputs(data),
			counts: {
				not_working: data.capabilities.filter((row) => row.state !== "works")
					.length,
				rows: data.capabilities.length,
				works: data.capabilities.filter((row) => row.state === "works").length,
			},
		},
		comparison: {
			by_verdict: verdictCounts(data.comparison),
			fails: data.comparison
				.filter((row) => row.verdict === "fails")
				.map((row) => String(row.id)),
			within: data.comparison
				.filter((row) => row.verdict === "within")
				.map((row) => String(row.id)),
		},
		definitions: DEFINITIONS,
		inputs_sha256: Object.fromEntries(
			Object.entries(data.texts).map(([name, text]) => [name, sha256(text)]),
		),
		operator:
			"This record states the evidence the rows give. The operator decided at the Phase 4 exit to ship on the extracted host (rebuild/exit/phase4.json, operator_decision), which answers the threshold question: the pane budgets served only the direct backend. The reference runtime budgets stay open.",
		outcome: decision.outcome,
		rule: RULE,
		stop_by: decision.stop_by,
		time_box: {
			box_minutes: time.box_minutes,
			spent_minutes: time.spent_minutes,
			within: time.spent_minutes <= time.box_minutes,
		},
		tradeoff: tradeoffInput(data.tradeoff),
		undecided_by: decision.undecided_by,
	};
	return canonicalJson(record);
}

function main(): void {
	const check = process.argv.includes("--check");
	const data = readDecisionData(REPO_ROOT);
	const text = decisionOutput(data);
	const record = JSON.parse(text) as { outcome: string };
	const findings = decisionFindings(record, data);
	if (data.comparison.length === 0)
		findings.push({ where: PXD_ROWS, problem: "no comparison rows" });
	for (const finding of findings)
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	const stale =
		findings.length > 0
			? 0
			: writeOrCheck(REPO_ROOT, [[DECISION_RECORD, text]], check);
	const decision = decide(data);
	const works = data.capabilities.filter((row) => row.state === "works").length;
	const receipt = `outcome=${decision.outcome} stop_rows=${decision.stop_by.length} undecided_rows=${decision.undecided_by.reduce((n, item) => n + item.rows.length, 0)} works=${works} not_working=${data.capabilities.length - works} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|phase1-decision|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|phase1-decision|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
