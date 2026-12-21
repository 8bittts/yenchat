// The Phase 1 stop decision as data (`_docs/16-rebuild.md` → Phase 1 exit
// decision): the plan's rule, every row it reads, and the outcome computed
// from those rows. The record is a statement of evidence; the operator's
// decision on the route is in `_docs/todos.md` (Phase 4).

import type { Finding, Row } from "../../lib/rebuild-data";

export const DECISION_RECORD = "rebuild/exit/decision/decision.json";

export const RULE =
	"Stop at the extracted host when a threshold fails, and record the decision here.";

export const OUTCOMES = ["continue", "stop", "undecided"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const DEFINITIONS: Record<string, string> = {
	continue:
		"At least one pane-budget pair is comparable with a threshold, no comparable threshold fails, no row the rule reads is pending or inconclusive, and every pane capability that does not work has a capability assignment.",
	stop: "A comparable threshold fails and no row the rule reads is pending or inconclusive: the migration stops at the extracted host.",
	undecided:
		"A row the rule reads is pending or inconclusive, a pane capability that does not work has no assignment, or no pane-budget pair is comparable, so the rows cannot decide; undecided_by names each such row.",
};

/** The rows the rule reads. */
export interface DecisionInputs {
	comparison: Row[];
	capabilities: Row[];
	assignments: Row[];
}

export interface UndecidedReason {
	reason: string;
	rows: string[];
}

export interface Decision {
	outcome: Outcome;
	stop_by: string[];
	undecided_by: UndecidedReason[];
}

const ids = (rows: Row[]): string[] => rows.map((row) => String(row.id)).sort();
const withVerdict = (rows: Row[], verdict: string): Row[] =>
	rows.filter((row) => row.verdict === verdict);

/** Pane capability ID to the CAP rows that name it in their `pane` list. */
export function assignmentsByCapability(
	assignments: Row[],
): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const cap of assignments) {
		for (const entry of (cap.pane as string[] | undefined) ?? []) {
			const pan = entry.split(" ")[0] ?? "";
			out.set(pan, [...(out.get(pan) ?? []), String(cap.id)].sort());
		}
	}
	return out;
}

export function notWorking(capabilities: Row[]): Row[] {
	return capabilities.filter((row) => row.state !== "works");
}

/** The outcome the rows give, with every row that stops or holds it. */
export function decide(inputs: DecisionInputs): Decision {
	const { comparison } = inputs;
	const stop_by = ids(withVerdict(comparison, "fails"));
	const assigned = assignmentsByCapability(inputs.assignments);
	const undecided_by: UndecidedReason[] = [
		{
			reason: "a reference budget is pending and needs the operator",
			rows: ids(withVerdict(comparison, "pending-operator")),
		},
		{
			reason: "a comparable pair lacks a fact a verdict needs",
			rows: ids(withVerdict(comparison, "inconclusive")),
		},
		{
			reason:
				"a pane capability that does not work has no capability assignment",
			rows: ids(
				notWorking(inputs.capabilities).filter(
					(row) => !assigned.has(String(row.id)),
				),
			),
		},
	].filter((item) => item.rows.length > 0);
	const decided = comparison.filter(
		(row) => row.verdict === "within" || row.verdict === "fails",
	);
	if (decided.length === 0) {
		undecided_by.push({
			reason:
				"no pane measurement is comparable with a budget, so no threshold can pass or fail",
			rows: ids(comparison.filter((row) => row.subject === "pane-measurement")),
		});
	}
	if (inputs.capabilities.length === 0) {
		undecided_by.push({ reason: "no pane capability rows", rows: [] });
	}
	let outcome: Outcome = "continue";
	if (undecided_by.length > 0) outcome = "undecided";
	else if (stop_by.length > 0) outcome = "stop";
	return { outcome, stop_by, undecided_by };
}

/**
 * The two invariants a record must keep whatever wrote it, then agreement
 * with the outcome the rows give.
 */
export function decisionFindings(
	record: { outcome: string },
	inputs: DecisionInputs,
): Finding[] {
	const findings: Finding[] = [];
	const failing = ids(withVerdict(inputs.comparison, "fails"));
	const pending = ids(withVerdict(inputs.comparison, "pending-operator"));
	if (record.outcome === "continue" && failing.length > 0) {
		findings.push({
			where: "decision",
			problem: `continue while a comparable threshold fails: ${failing.join(" ")}`,
		});
	}
	if (
		(record.outcome === "continue" || record.outcome === "stop") &&
		pending.length > 0
	) {
		findings.push({
			where: "decision",
			problem: `${record.outcome} while a row it needs is pending: ${pending.join(" ")}`,
		});
	}
	const derived = decide(inputs).outcome;
	if (record.outcome !== derived) {
		findings.push({
			where: "decision",
			problem: `outcome ${record.outcome}, but the rows give ${derived}`,
		});
	}
	return findings;
}

/** The capability inputs as the record lists them. */
export function capabilityInputs(inputs: DecisionInputs): {
	works: string[];
	not_working: { id: string; state: string; assignments: string[] }[];
} {
	const assigned = assignmentsByCapability(inputs.assignments);
	return {
		works: ids(inputs.capabilities.filter((row) => row.state === "works")),
		not_working: notWorking(inputs.capabilities)
			.map((row) => ({
				id: String(row.id),
				state: String(row.state),
				assignments: assigned.get(String(row.id)) ?? [],
			}))
			.sort((a, b) => (a.id < b.id ? -1 : 1)),
	};
}
