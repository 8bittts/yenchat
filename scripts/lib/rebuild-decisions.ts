// Product decisions that retire rebuild rows (`_docs/16-rebuild.md` →
// Retired rows). `rebuild/decisions.json` names each decision once, with its
// date, its record in `_docs/00-foundation.md` and the row ids it retires per
// set; a retired row keeps its id and names the decision. `rebuild-data.ts`
// validates both sides, and a generator keeps a vanished row through
// `carryRetiredRows`, so a removed surface never loses its row and an id is
// never reused. `tests/374-rebuild-retired-rows.test.ts` proves each rule.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Row, RowSetSpec } from "./rebuild-data";

export const DECISIONS_PATH = "rebuild/decisions.json";
export const RETIRED_STATUS = "not-applicable";
export const DECISION_RECORD = "_docs/00-foundation.md#decisions";
/** An inventory group has no status: a decision retires it as a `retire` group with this reason, and its `drop` is the reason text. */
export const GROUP_RETIRE_REASON = "product-decision";

export interface Decision {
	id: string;
	date: string;
	record: string;
	summary: string;
	/** The reason a generator writes on a row it retires. */
	reason: string;
	/** Per row set name: exact ids, or prefixes that end in `*`. */
	retires: Record<string, string[]>;
}

const DECISION_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** The committed decisions, or none when the table is absent. */
export function readDecisions(repoRoot: string): Decision[] {
	const path = join(repoRoot, DECISIONS_PATH);
	if (!existsSync(path)) return [];
	const parsed = JSON.parse(readFileSync(path, "utf8")) as {
		decisions?: Decision[];
	};
	return Array.isArray(parsed.decisions) ? parsed.decisions : [];
}

/** An exact id, or every id that starts with the text before a final `*`. */
export function retirePatternMatches(pattern: string, id: string): boolean {
	if (pattern.endsWith("*")) return id.startsWith(pattern.slice(0, -1));
	return pattern === id;
}

/** The decision that lists `id` in `set`, if one does. */
export function decisionFor(
	decisions: Decision[],
	set: string,
	id: string,
): Decision | undefined {
	return decisions.find((decision) =>
		(decision.retires?.[set] ?? []).some((p) => retirePatternMatches(p, id)),
	);
}

/**
 * The id a generator gives a row whose old id a decision retired: the old id
 * is never reused, so a row with a new contract for the same subject takes
 * `<old id>.after-<decision>`.
 */
export function successorId(
	decisions: Decision[],
	set: string,
	id: string,
): string {
	const decision = decisionFor(decisions, set, id);
	return decision ? `${id}.after-${decision.id}` : id;
}

/** The decision a successor id names, if it is one. */
export function successorDecision(id: string): string | null {
	return /\.after-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(id)?.[1] ?? null;
}

export function isRetiredRow(row: Row): boolean {
	return row.status === RETIRED_STATUS && typeof row.retirement === "string";
}

/** A row retired by `decision`; an acceptance row loses its case fields. */
export function retireRow(row: Row, kind: string, decision: Decision): Row {
	const retired: Row = {
		...row,
		retirement: decision.id,
		reason: decision.reason,
		status: RETIRED_STATUS,
	};
	if (kind === "acceptance") {
		retired.fixture = null;
		retired.expected = null;
		retired.check = null;
	}
	return retired;
}

export interface CarryInput {
	set: string;
	kind: string;
	/** What the generator derived from the tree now. */
	fresh: Row[];
	/** The committed rows of the set. */
	committed: Row[];
	decisions: Decision[];
}

/**
 * The rows a generator writes: the fresh rows, plus every committed row that
 * vanished from the tree and that a decision lists, retired. Another vanished
 * row goes, as before. A fresh row a decision lists is a finding, because the
 * tree still has a surface the decision removed.
 */
export function carryRetiredRows(input: CarryInput): {
	rows: Row[];
	findings: Finding[];
} {
	const findings: Finding[] = [];
	const freshIds = new Set(input.fresh.map((row) => String(row.id)));
	for (const id of freshIds) {
		const decision = decisionFor(input.decisions, input.set, id);
		if (decision) {
			findings.push({
				where: input.set,
				problem: `the tree still has ${id}, whose surface decision ${decision.id} removed`,
			});
		}
	}
	const carried: Row[] = [];
	for (const row of input.committed) {
		const id = String(row.id);
		if (freshIds.has(id)) continue;
		if (isRetiredRow(row)) {
			carried.push(row);
			continue;
		}
		const decision = decisionFor(input.decisions, input.set, id);
		if (decision) carried.push(retireRow(row, input.kind, decision));
	}
	const rows = [...input.fresh, ...carried].sort((a, b) =>
		String(a.id) < String(b.id) ? -1 : 1,
	);
	return { rows, findings };
}

function headerProblems(decision: Decision, repoRoot: string): string[] {
	const problems: string[] = [];
	if (!DECISION_ID.test(String(decision.id))) problems.push("bad decision id");
	if (!ISO_DATE.test(String(decision.date))) problems.push("bad date");
	if (decision.record !== DECISION_RECORD) {
		problems.push(`record is not ${DECISION_RECORD}`);
	} else if (!existsSync(join(repoRoot, decision.record.split("#")[0] ?? ""))) {
		problems.push("record file is missing");
	}
	for (const field of ["summary", "reason"] as const) {
		const text = decision[field];
		if (typeof text !== "string" || text.trim() === "") {
			problems.push(`empty ${field}`);
		}
	}
	return problems;
}

function setProblems(
	set: string,
	patterns: unknown,
	spec: RowSetSpec | undefined,
): string[] {
	if (!spec) return [`names unregistered set ${set}`];
	if (!Array.isArray(patterns) || patterns.length === 0) {
		return [`retires no row of ${set}`];
	}
	return patterns
		.map(String)
		.filter((pattern) => !pattern.startsWith(`${spec.id_prefix}-`))
		.map(
			(pattern) => `pattern ${pattern} does not start with ${spec.id_prefix}-`,
		);
}

function decisionEntryFindings(
	decision: Decision,
	repoRoot: string,
	specs: Map<string, RowSetSpec>,
): Finding[] {
	const retires = decision.retires ?? {};
	const problems = headerProblems(decision, repoRoot);
	if (Object.keys(retires).length === 0) problems.push("retires no row");
	for (const [set, patterns] of Object.entries(retires)) {
		problems.push(...setProblems(set, patterns, specs.get(set)));
	}
	const where = `${DECISIONS_PATH}:${decision.id}`;
	return problems.map((problem) => ({ where, problem }));
}

/** Findings of the decision table itself. */
export function decisionTableFindings(
	repoRoot: string,
	decisions: Decision[],
	specs: RowSetSpec[],
): Finding[] {
	const bySet = new Map(specs.map((spec) => [spec.name, spec]));
	const findings: Finding[] = [];
	const seen = new Set<string>();
	for (const decision of decisions) {
		if (seen.has(decision.id)) {
			findings.push({
				where: DECISIONS_PATH,
				problem: `duplicate decision ${decision.id}`,
			});
		}
		seen.add(decision.id);
		findings.push(...decisionEntryFindings(decision, repoRoot, bySet));
	}
	return findings;
}

/** The field that holds a row's retired state, and the value it must have. */
function retiredState(spec: RowSetSpec): { field: string; value: string } {
	return spec.kind === "inventory"
		? { field: "disposition", value: "retire" }
		: { field: "status", value: RETIRED_STATUS };
}

function citedDecisionFindings(
	row: Row,
	spec: RowSetSpec,
	where: string,
	decisions: Decision[],
): Finding[] {
	const name = String(row.retirement);
	const decision = decisions.find((d) => d.id === name);
	if (!decision) return [{ where, problem: `unknown decision ${name}` }];
	const findings: Finding[] = [];
	const state = retiredState(spec);
	if (row[state.field] !== state.value) {
		findings.push({
			where,
			problem: `names decision ${name} but its ${state.field} is ${String(row[state.field])}`,
		});
	}
	const listed = (decision.retires?.[spec.name] ?? []).some((p) =>
		retirePatternMatches(p, String(row.id)),
	);
	if (!listed) {
		findings.push({
			where,
			problem: `decision ${name} does not list ${String(row.id)}`,
		});
	}
	return findings;
}

/** A retired row's reason: `reason`, or an inventory group's `drop`. */
function reasonProblem(row: Row, spec: RowSetSpec): string | null {
	if (spec.kind === "acceptance") return null;
	const field = spec.kind === "inventory" ? "drop" : "reason";
	const text = row[field];
	if (typeof text === "string" && text.trim() !== "") return null;
	return spec.kind === "inventory"
		? "retired without a drop"
		: "not-applicable without a reason";
}

/**
 * A row that names a decision must be retired by it and listed in it; a row a
 * decision lists must be retired; a record row is not-applicable only through
 * a decision, because that kind has no case to judge. An inventory group is
 * retired as a `retire` group whose `drop` gives the reason.
 */
export function retirementFindings(
	row: Row,
	spec: RowSetSpec,
	where: string,
	decisions: Decision[],
): Finding[] {
	if ("retirement" in row) {
		const findings = citedDecisionFindings(row, spec, where, decisions);
		const problem = reasonProblem(row, spec);
		if (problem) findings.push({ where, problem });
		return findings;
	}
	const findings: Finding[] = [];
	if (spec.kind !== "acceptance" && row.status === RETIRED_STATUS) {
		findings.push({ where, problem: "not-applicable without a decision" });
	}
	const decision = decisionFor(decisions, spec.name, String(row.id));
	if (decision) {
		const state = spec.kind === "acceptance" ? String(row.status) : "live";
		findings.push({
			where,
			problem: `${String(row.id)} is ${state}, but decision ${decision.id} removed its surface`,
		});
	}
	return findings;
}
