// The Phase 4 exit decision as data (`_docs/16-rebuild.md` → Phase 4 exit
// decision): the plan's exit rule, one `phase4-exit` (PFE) row per input that
// answers one of its three questions (correctness and coverage, maintenance
// work, budgets) with the record field that gives its state, and the outcome
// computed from the rows: proceed, keep-extracted-host, or undecided with the
// exact rows that hold it. The operator's decision stands beside the outcome.
//
// It fails closed: on a record that says proceed while a row is pending or
// not met, a record that differs from what the rows give, an input record of
// another pin or other sources than the tree's (each input generator's own
// exported rules), a row that cites a record or row that does not exist, an
// input file that is missing, and a plan that no longer says the rule, the
// stop rule or the operator's decision.
//
// Usage: bun scripts/rebuild/97-phase4-exit.ts [--check]
// Prints RAN|phase4-exit|outcome=<proceed|keep-extracted-host|undecided> rows=<n> met=<n> not_met=<n> pending=<n> agent=<n> operator=<n> person=<n> generators_checked=<n> findings=0 stale=0.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
} from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import {
	counts,
	DECISION,
	DEFINITIONS,
	decide,
	decisionFindings,
	EXIT_RECORD,
	type ExitRow,
	PLAN_FILE,
	QUESTIONS,
	ROWS_FILE,
	RULE,
	ruleFindings,
	STOP_RULE,
} from "./lib/phase4-exit";
import { FRESHNESS_CHECKS, freshnessFindings } from "./lib/phase4-exit-fresh";
import {
	causeSourceFindings,
	citationFindings,
	inputDigests,
	inputFileFindings,
	overrideFindings,
	readExitInputs,
} from "./lib/phase4-exit-inputs";
import { allExitRows, OWNED_CODE_LIMIT } from "./lib/phase4-exit-rows";

export interface ExitOutput {
	rows: ExitRow[];
	rowsText: string;
	recordText: string;
}

/** The rows and the record the tree at `root` gives; reads committed files only. */
export function exitOutput(root: string): ExitOutput {
	const inputs = readExitInputs(root);
	const rows = allExitRows(inputs);
	const decision = decide(rows);
	const rowsText = canonicalJsonl(rows as unknown as Record<string, unknown>[]);
	const record = {
		counts: counts(rows),
		definitions: DEFINITIONS,
		held_by: decision.held_by,
		inputs_sha256: inputDigests(root),
		operator:
			"The outcome states what the rows give, and operator_decision what the operator decided; no row computes the decision, and the decision changes no row. While the outcome is undecided or keep-extracted-host, stop_rule holds.",
		operator_decision: {
			made_by: "operator",
			source: `${PLAN_FILE} → Phase 4`,
			statement: DECISION,
		},
		outcome: decision.outcome,
		owned_code: {
			...inputs.owned,
			limit: OWNED_CODE_LIMIT,
			rule: "Non-blank lines of the Swift, C and header files under yen-direct/Sources, yen-vt/Sources and yen-vt/Tests, against 44-adapter-tradeoff.ts's extracted-host total computed again from the tree. The counts are not like for like: the direct count is today's packages with their tests, and the extracted-host total is the app's Swift under macos/Sources plus BUD-lines-total.",
		},
		questions: QUESTIONS,
		rule: RULE,
		rule_source: `${PLAN_FILE} → POSSIBLE LATER → Direct libghostty-vt backend`,
		stop_rule: STOP_RULE,
		unanswered: decision.unanswered,
	};
	return { rows, rowsText, recordText: canonicalJson(record) };
}

/** Every rule the generator holds the tree to, and with `check` the committed record. */
export function exitFindings(
	root: string,
	out: ExitOutput,
	check: boolean,
): Finding[] {
	const findings = [
		...ruleFindings(readFileSync(join(root, PLAN_FILE), "utf8")),
		...inputFileFindings(root),
		...freshnessFindings(root),
		...causeSourceFindings(root),
		...citationFindings(root, out.rows),
		...overrideFindings(out.rows),
		...decisionFindings(JSON.parse(out.recordText), out.rows),
	];
	const committed = join(root, EXIT_RECORD);
	if (check && existsSync(committed))
		findings.push(
			...decisionFindings(
				JSON.parse(readFileSync(committed, "utf8")),
				out.rows,
			),
		);
	if (out.rows.length === 0)
		findings.push({ where: ROWS_FILE, problem: "no rows" });
	return findings;
}

function receipt(out: ExitOutput, findings: number): string {
	const c = counts(out.rows);
	const who = (w: string) => c.by_who[w] ?? 0;
	const outcome = (JSON.parse(out.recordText) as { outcome: string }).outcome;
	return `outcome=${outcome} rows=${c.rows} met=${c.by_state.met} not_met=${c.by_state["not-met"]} pending=${c.by_state.pending} agent=${who("agent")} operator=${who("operator")} person=${who("person")} generators_checked=${FRESHNESS_CHECKS.length} findings=${findings}`;
}

function main(): void {
	const check = process.argv.includes("--check");
	const out = exitOutput(REPO_ROOT);
	const findings = exitFindings(REPO_ROOT, out, check);
	for (const f of findings) console.error(`FAIL ${f.where}: ${f.problem}`);
	const stale =
		findings.length > 0
			? 0
			: writeOrCheck(
					REPO_ROOT,
					[
						[ROWS_FILE, out.rowsText],
						[EXIT_RECORD, out.recordText],
					],
					check,
				);
	const line = receipt(out, findings.length);
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|phase4-exit|${line} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|phase4-exit|${line} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
