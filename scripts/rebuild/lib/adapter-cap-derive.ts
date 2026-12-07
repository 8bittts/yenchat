// Derive the capability assignment rows (`CAP`) from the table in
// `adapter-capabilities.ts`, the committed classification (`ESC` and its
// record), the adapter operations (`ADP`), the throwaway pane (`PAN`), the
// budgets (`BUD`) and the upstream measurement in `rebuild/adapter/upstream.json`.
// Pure: tests/210 runs it on fixture copies for its negative controls.

import type { Row } from "../../lib/rebuild-data";
import { ASSIGNMENTS, type Assignment } from "./adapter-capabilities";
import { OWNER_DOC } from "./adapter-model";
import type { GroupFacts } from "./adapter-upstream";

export const CONFIG_FACETS = [
	"parsing",
	"defaults",
	"aliases",
	"keybindings",
	"reload",
	"errors",
];

export interface Upstream {
	engine_commit: string;
	groups: Record<string, GroupFacts>;
}

export interface CapInputs {
	/** `host_owned_capabilities[].capability` of the classification record. */
	hostOwned: string[];
	classes: Row[];
	operations: Row[];
	pane: Row[];
	budgets: Row[];
	upstream: Upstream;
	/** The text of `_docs/todos.md`, for the quoted workloads. */
	plan: string;
	assignments?: Assignment[] | undefined;
}

function internals(groups: string[], upstream: Upstream): boolean {
	return groups.some((g) => {
		const facts = upstream.groups[g];
		return (
			facts !== undefined &&
			(facts.reaches_vt_core > 0 || facts.imports_vt_core.length > 0)
		);
	});
}

function exactlyOnce(keys: string[], want: string[], label: string): string[] {
	const problems: string[] = [];
	for (const k of want) {
		const n = keys.filter((x) => x === k).length;
		if (n !== 1) problems.push(`${label} ${k}: ${n} rows, not exactly one`);
	}
	for (const k of new Set(keys)) {
		if (!want.includes(k)) problems.push(`${label} ${k}: not in the list`);
	}
	return problems;
}

function referenceProblems(a: Assignment, inputs: CapInputs): string[] {
	const problems: string[] = [];
	const pan = new Set(inputs.pane.map((r) => String(r.id)));
	const bud = new Set(inputs.budgets.map((r) => String(r.id)));
	const names = a.options.map((o) => o.name);
	for (const name of [a.recommended, a.fallback]) {
		if (!names.includes(name)) problems.push(`CAP-${a.key}: no option ${name}`);
	}
	for (const id of a.pane) {
		if (!pan.has(id)) problems.push(`CAP-${a.key}: unknown ${id}`);
	}
	for (const id of a.budgets) {
		if (!bud.has(id)) problems.push(`CAP-${a.key}: unknown ${id}`);
	}
	for (const text of a.comparison) {
		if (!inputs.plan.includes(text)) {
			problems.push(`CAP-${a.key}: workload not in the plan: ${text}`);
		}
	}
	for (const g of [...a.comparator, ...a.options.flatMap((o) => o.groups)]) {
		if (!inputs.upstream.groups[g])
			problems.push(`CAP-${a.key}: unknown group ${g}`);
	}
	return problems;
}

function optionProblems(a: Assignment, upstream: Upstream): string[] {
	return a.options
		.filter((o) => o.mode === "direct-vt" && internals(o.groups, upstream))
		.map(
			(o) =>
				`CAP-${a.key}: option ${o.name} is direct-vt but its files import engine internals`,
		);
}

/** Problems that make the assignment set wrong; empty means it holds. */
export function capabilityFindings(inputs: CapInputs): string[] {
	const table = inputs.assignments ?? ASSIGNMENTS;
	const of = (kind: string) =>
		table.filter((a) => a.kind === kind).map((a) => a.key);
	const problems = [
		...exactlyOnce(of("capability"), inputs.hostOwned, "capability"),
		...exactlyOnce(
			of("config-facet"),
			CONFIG_FACETS.map((f) => `configuration.${f}`),
			"config facet",
		),
	];
	for (const a of table) {
		problems.push(
			...referenceProblems(a, inputs),
			...optionProblems(a, inputs.upstream),
		);
	}
	return problems;
}

function linesOf(groups: string[], upstream: Upstream): Record<string, number> {
	return Object.fromEntries(
		groups.map((g) => [g, upstream.groups[g]?.host_lines ?? 0]),
	);
}

function operationsFor(a: Assignment, operations: Row[]): string[] {
	const cap = a.kind === "config-facet" ? "configuration" : a.key;
	return operations
		.filter(
			(r) =>
				r.row_kind === "operation" &&
				(r.host_capabilities as string[]).includes(cap),
		)
		.map((r) => String(r.id))
		.sort();
}

function capabilityRow(a: Assignment, inputs: CapInputs): Row {
	const state = new Map(
		inputs.pane.map((r) => [String(r.id), String(r.state)]),
	);
	const comparator = linesOf(a.comparator, inputs.upstream);
	return {
		adp_operations: operationsFor(a, inputs.operations),
		budgets: a.budgets,
		comparison: a.comparison,
		comparator_lines: comparator,
		comparator_total: Object.values(comparator).reduce((x, y) => x + y, 0),
		covers: a.covers,
		esc_items:
			a.kind === "capability"
				? inputs.classes.filter(
						(c) => c.provider === "host-owned" && c.capability === a.key,
					).length
				: null,
		evidence: "source-inspected",
		fallback: a.fallback,
		id: `CAP-${a.key}`,
		kind: a.kind,
		options: a.options.map((o) => ({
			...o,
			imports_engine_internals: internals(o.groups, inputs.upstream),
			lines: Object.values(linesOf(o.groups, inputs.upstream)).reduce(
				(x, y) => x + y,
				0,
			),
		})),
		owner: OWNER_DOC,
		owner_role: a.owner_role,
		pane: a.pane.map((id) => `${id} ${state.get(id) ?? "unknown"}`),
		reason: a.reason,
		recommended: a.recommended,
		status: "proposed",
	};
}

export function capabilityRows(inputs: CapInputs): Row[] {
	return (inputs.assignments ?? ASSIGNMENTS).map((a) =>
		capabilityRow(a, inputs),
	);
}

export function capabilitySummary(rows: Row[]): Record<string, unknown> {
	const byKind: Record<string, number> = {};
	for (const r of rows)
		byKind[String(r.kind)] = (byKind[String(r.kind)] ?? 0) + 1;
	const sources: Record<string, number> = {};
	for (const r of rows) {
		const rec = (r.options as { name: string; source: string }[]).find(
			(o) => o.name === r.recommended,
		);
		const k = rec?.source ?? "unknown";
		sources[k] = (sources[k] ?? 0) + 1;
	}
	return {
		kinds: byKind,
		recommended_sources: sources,
		rows: rows.length,
		status: "proposed",
		without_pane_evidence: rows
			.filter((r) => (r.pane as string[]).length === 0)
			.map((r) => r.id),
	};
}
