// Derive the adapter operation rows (`ADP`) from the committed used surface
// (`ESU`), its classification (`ESC`), the YEN baseline (`YNB`) and the
// mirror facts in `rebuild/adapter/sources.json`. Pure: tests/210 calls the
// same functions on fixture copies for its negative controls.

import type { Row } from "../../lib/rebuild-data";
import { CITES, type CiteName } from "./adapter-cites";
import {
	AREAS,
	countBy,
	OWNER_DOC,
	type ResolvedCite,
	sortedUnique,
} from "./adapter-model";
import {
	EXCLUDED_REASON,
	OPERATIONS,
	type Operation,
	type Select,
} from "./adapter-operations";
import type { FileSites, SiteFile } from "./adapter-sites";

export interface Sources {
	cites: Record<string, ResolvedCite>;
	files: SiteFile[];
	guides: Record<string, { headings: string[]; sha256: string }>;
	sites: Record<string, FileSites[]>;
}

export interface OperationInputs {
	used: Row[];
	classes: Row[];
	baseline: Row[];
	sources: Sources;
	operations?: Operation[] | undefined;
}

/** The engine wrapper folder: upstream's `macos/Sources/Ghostty`, renamed. */
export const WRAPPER_DIR = "macos/Sources/YEN/";

const DIRECT_KINDS = new Set(["function", "action-tag", "callback"]);

function escKey(id: string): string {
	return id.replace(/^ESU-/, "ESC-");
}

function selects(select: Select, row: Row, esc: Row | undefined): boolean {
	const name = String(row.name);
	switch (row.kind) {
		case "function":
			return select.functions?.includes(name) ?? false;
		case "action-tag":
			return (
				select.tags?.includes(name.replace(/^GHOSTTY_ACTION_/, "")) ?? false
			);
		case "callback":
			return select.callbacks?.includes(name) ?? false;
		case "binding-action":
			return bindingSelected(select, esc);
		default:
			return select.kinds?.includes(String(row.kind)) ?? false;
	}
}

function bindingSelected(select: Select, esc: Row | undefined): boolean {
	const b = select.bindings;
	if (!b || !esc) return false;
	if (b.provider) return esc.provider === b.provider;
	return (
		esc.provider === "host-owned" &&
		(b.capabilities ?? []).includes(String(esc.capability))
	);
}

/** Each used item's operations, keyed by `ESU` id. */
export function membership(inputs: OperationInputs): Map<string, string[]> {
	const ops = inputs.operations ?? OPERATIONS;
	const esc = new Map(inputs.classes.map((r) => [String(r.id), r]));
	const out = new Map<string, string[]>();
	for (const row of inputs.used.filter((r) => r.used === true)) {
		const id = String(row.id);
		const c = esc.get(escKey(id));
		out.set(
			id,
			ops.filter((op) => selects(op.select, row, c)).map((op) => op.key),
		);
	}
	return out;
}

/** Problems that make the operation set wrong; empty means it holds. */
export function operationFindings(inputs: OperationInputs): string[] {
	const ops = inputs.operations ?? OPERATIONS;
	const problems: string[] = [];
	const esc = new Set(inputs.classes.map((r) => String(r.id)));
	const member = membership(inputs);
	for (const [id, keys] of member) {
		if (!esc.has(escKey(id))) problems.push(`${id}: no ESC classification`);
		if (keys.length === 0) problems.push(`${id}: in no adapter operation`);
		if (keys.length > 1) {
			problems.push(`${id}: in ${keys.length} operations (${keys.join(", ")})`);
		}
	}
	const keysWithItems = new Set([...member.values()].flat());
	for (const op of ops) {
		if (!keysWithItems.has(op.key)) problems.push(`${op.key}: selects no item`);
		if (!(AREAS as readonly string[]).includes(op.area)) {
			problems.push(`${op.key}: unknown area ${op.area}`);
		}
		problems.push(...referenceFindings(op, inputs.sources));
	}
	if (new Set(ops.map((o) => o.key)).size !== ops.length) {
		problems.push("two operations share a key");
	}
	return problems;
}

function referenceFindings(
	op: { key: string; cites: CiteName[]; guides: string[] },
	sources: Sources,
): string[] {
	const problems: string[] = [];
	for (const name of op.cites) {
		if (!sources.cites[name])
			problems.push(`${op.key}: cite ${name} unresolved`);
	}
	for (const ref of op.guides) {
		const [page, heading] = ref.split("#");
		if (!sources.guides[page as string]?.headings.includes(heading as string)) {
			problems.push(`${op.key}: guide section ${ref} not found`);
		}
	}
	return problems;
}

interface Tally {
	sites: Record<string, number>;
	files: Map<string, number>;
}

function tally(items: Row[], sources: Sources): Tally {
	const owner = new Map(sources.files.map((f) => [f.path, f.owner]));
	const sites: Record<string, number> = { inherited: 0, patched: 0, yen: 0 };
	const files = new Map<string, number>();
	for (const row of items) {
		for (const s of sources.sites[String(row.id)] ?? []) {
			const o = owner.get(s.path) ?? "yen";
			sites[o] = (sites[o] ?? 0) + s.count;
			files.set(s.path, (files.get(s.path) ?? 0) + s.count);
		}
	}
	return { sites, files };
}

function callerFiles(t: Tally, sources: Sources): Record<string, number> {
	const owner = new Map(sources.files.map((f) => [f.path, f.owner]));
	const out: Record<string, number> = { inherited: 0, patched: 0, yen: 0 };
	for (const path of t.files.keys()) {
		const o = owner.get(path) ?? "yen";
		out[o] = (out[o] ?? 0) + 1;
	}
	return out;
}

function topCallers(t: Tally): string[] {
	return [...t.files.entries()]
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
		.slice(0, 3)
		.map(([path, n]) => `${path} (${n})`);
}

function outsideWrappers(items: Row[], sources: Sources): string[] {
	const paths = items
		.filter((r) => DIRECT_KINDS.has(String(r.kind)))
		.flatMap((r) => (sources.sites[String(r.id)] ?? []).map((s) => s.path));
	return sortedUnique(paths.filter((p) => !p.startsWith(WRAPPER_DIR)));
}

function directVt(classes: Row[]): {
	released: string[];
	host_capabilities: string[];
	providers: Record<string, number>;
} {
	return {
		released: sortedUnique(
			classes.flatMap((c) => [
				...((c.replacement as string[]) ?? []),
				...((c.uses as string[]) ?? []),
			]),
		),
		host_capabilities: sortedUnique(
			classes
				.filter((c) => c.provider === "host-owned")
				.map((c) => String(c.capability)),
		),
		providers: countBy(classes, (c) => String(c.provider)),
	};
}

function operationRow(
	op: Operation,
	items: Row[],
	classes: Row[],
	sources: Sources,
): Row {
	const t = tally(items, sources);
	const sitesTotal = Object.values(t.sites).reduce((a, b) => a + b, 0);
	return {
		area: op.area,
		call_thread: op.call_thread,
		callback_thread: op.callback_thread,
		caller_files: callerFiles(t, sources),
		crossing: op.crossing,
		does: op.does,
		evidence: op.thread_evidence,
		guides: op.guides,
		id: `ADP-${op.key}`,
		inherited_only:
			sitesTotal > 0 && (t.sites.patched ?? 0) + (t.sites.yen ?? 0) === 0,
		item_kinds: countBy(items, (r) => String(r.kind)),
		items: items.map((r) => String(r.id)).sort(),
		ordering: op.ordering,
		outside_wrappers: outsideWrappers(items, sources),
		owner: OWNER_DOC,
		row_kind: "operation",
		settle_by: op.settle_by ?? null,
		sites: t.sites,
		thread_sources: op.cites.map((name) => {
			const c = sources.cites[name] as ResolvedCite;
			return `${c.path}:${c.line}`;
		}),
		top_callers: topCallers(t),
		...directVt(classes),
	};
}

function reachable(name: string, baseline: Row[]): string[] {
	return baseline
		.filter(
			(r) =>
				r.reachable === true &&
				r.name === name &&
				(r.surface === "keybind-action" || r.surface === "palette"),
		)
		.map((r) => String(r.id))
		.sort();
}

function excludedRow(row: Row, baseline: Row[]): Row {
	const kind = String(row.kind);
	const user =
		kind === "binding-action" ? reachable(String(row.name), baseline) : [];
	return {
		area: "none",
		evidence: "source-inspected",
		id: `ADP-unused.${String(row.id).replace(/^ESU-/, "")}`,
		items: [String(row.id)],
		owner: OWNER_DOC,
		reason: EXCLUDED_REASON[kind] ?? "No product call site.",
		row_kind: "excluded",
		user_reachable: user,
	};
}

/** Every `ADP` row: one per operation and one per unused engine item. */
export function operationRows(inputs: OperationInputs): Row[] {
	const ops = inputs.operations ?? OPERATIONS;
	const member = membership(inputs);
	const used = new Map(inputs.used.map((r) => [String(r.id), r]));
	const esc = new Map(inputs.classes.map((r) => [String(r.id), r]));
	const rows: Row[] = ops.map((op) => {
		const ids = [...member.entries()]
			.filter(([, keys]) => keys.includes(op.key))
			.map(([id]) => id);
		const items = ids.map((id) => used.get(id) as Row);
		const classes = ids
			.map((id) => esc.get(escKey(id)))
			.filter((c): c is Row => c !== undefined);
		return operationRow(op, items, classes, inputs.sources);
	});
	for (const row of inputs.used.filter((r) => r.used !== true)) {
		rows.push(excludedRow(row, inputs.baseline));
	}
	return rows;
}

/** The summary record of the `ADP` set. */
export function operationSummary(rows: Row[]): Record<string, unknown> {
	const ops = rows.filter((r) => r.row_kind === "operation");
	const excluded = rows.filter((r) => r.row_kind === "excluded");
	const areas: Record<string, { items: number; operations: number }> = {};
	for (const area of AREAS) {
		const inArea = ops.filter((r) => r.area === area);
		areas[area] = {
			items: inArea.reduce((a, r) => a + (r.items as string[]).length, 0),
			operations: inArea.length,
		};
	}
	return {
		areas,
		excluded: countBy(
			excluded,
			(r) =>
				String((r.items as string[])[0])
					.replace(/^ESU-/, "")
					.split(".")[0] as string,
		),
		excluded_user_reachable: excluded.filter(
			(r) => (r.user_reachable as string[]).length > 0,
		).length,
		inherited_only: ops.filter((r) => r.inherited_only).map((r) => r.id),
		operations: ops.length,
		outside_wrappers: sortedUnique(
			ops.flatMap((r) => r.outside_wrappers as string[]),
		),
		thread_unverified: ops
			.filter((r) => r.evidence === "unverified")
			.map((r) => r.id),
		used_items: ops.reduce((a, r) => a + (r.items as string[]).length, 0),
	};
}

/** Cite names the operations use, so the generator resolves only those and the contract's. */
export function operationCiteNames(): CiteName[] {
	return sortedUnique(OPERATIONS.flatMap((o) => o.cites)) as CiteName[];
}

export { CITES };
