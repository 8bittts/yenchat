// Derive the engine-surface classification from the used-surface rows, the
// release-surface rows and the table in engine-classes.ts. Pure, so
// scripts/rebuild/33-engine-classification.ts writes the result and
// tests/193 re-derives it byte for byte (`_docs/16-rebuild.md`).

import type { Finding, Row } from "../../lib/rebuild-data";
import {
	CAPABILITIES,
	KIND_RULES,
	PROVIDERS,
	RULES,
	type Rule,
} from "./engine-classes";
import { idKey } from "./engine-used";

export const CLASS_SET_FILE = "rows/engine-classification.jsonl";
export const CLASS_RECORD_FILE = "rebuild/engine-surface/classification.json";
const OWNER_DOC = "_docs/16-rebuild.md";

interface ReleaseIndex {
	symbols: Set<string>;
	effects: Set<string>;
	features: Map<string, string[]>;
}

export function releaseIndex(release: Row[]): ReleaseIndex {
	const callbackTypes = new Set(
		release.filter((r) => r.kind === "callback").map((r) => String(r.name)),
	);
	const symbols = new Set<string>();
	const effects = new Set<string>();
	const features = new Map<string, string[]>();
	for (const row of release) {
		const name = String(row.name);
		if (
			row.kind !== "type" &&
			row.kind !== "callback" &&
			row.kind !== "feature"
		) {
			symbols.add(name);
		}
		if (
			row.enum === "GhosttyTerminalOption" &&
			callbackTypes.has(String(row.value_type))
		) {
			effects.add(name);
		}
		if (row.kind === "function") features.set(name, row.features as string[]);
	}
	return { symbols, effects, features };
}

function ruleFor(row: Row): Rule | undefined {
	return RULES[`${row.kind}:${row.name}`] ?? KIND_RULES[String(row.kind)];
}

function shapeFindings(rule: Rule, where: string): Finding[] {
	const out: Finding[] = [];
	const bad = (problem: string) => out.push({ where, problem });
	if (!(PROVIDERS as readonly string[]).includes(rule.provider)) {
		bad(`unknown provider ${rule.provider}`);
	}
	if (rule.provider === "library" && !rule.symbols?.length) {
		bad("library row names no released symbol");
	}
	if (rule.provider === "host-callback" && !rule.callbacks?.length) {
		bad("host-callback row names no effect");
	}
	const owned = rule.provider === "host-owned";
	if (owned !== (rule.capability !== undefined)) {
		bad("capability is set exactly on host-owned rows");
	}
	if (
		rule.capability &&
		!(CAPABILITIES as readonly string[]).includes(rule.capability)
	) {
		bad(`unknown capability ${rule.capability}`);
	}
	if (!rule.basis.trim()) bad("empty basis");
	return out;
}

function symbolFindings(
	rule: Rule,
	index: ReleaseIndex,
	where: string,
): Finding[] {
	const out: Finding[] = [];
	for (const symbol of [...(rule.symbols ?? []), ...(rule.uses ?? [])]) {
		if (!index.symbols.has(symbol)) {
			out.push({ where, problem: `${symbol} is not in the released headers` });
		}
	}
	for (const callback of rule.callbacks ?? []) {
		if (!index.effects.has(callback)) {
			out.push({ where, problem: `${callback} is not a released effect` });
		}
	}
	return out;
}

function featuresOf(rule: Rule, index: ReleaseIndex): string[] {
	const out = new Set<string>();
	for (const symbol of [...(rule.symbols ?? []), ...(rule.uses ?? [])]) {
		for (const feature of index.features.get(symbol) ?? []) out.add(feature);
	}
	return [...out].sort();
}

function classRow(row: Row, rule: Rule, index: ReleaseIndex): Row {
	return {
		basis: rule.basis,
		capability: rule.capability ?? null,
		evidence: "source-inspected",
		features: featuresOf(rule, index),
		id: `ESC-${idKey(String(row.kind), String(row.name))}`,
		kind: row.kind,
		name: row.name,
		owner: OWNER_DOC,
		provider: rule.provider,
		replacement: rule.symbols ?? rule.callbacks ?? [],
		uses: rule.uses ?? [],
	};
}

/** One classification row per used item, and a finding for each gap. */
export function classify(
	used: Row[],
	release: Row[],
): { rows: Row[]; findings: Finding[] } {
	const index = releaseIndex(release);
	const rows: Row[] = [];
	const findings: Finding[] = [];
	const usedKeys = new Set<string>();
	for (const row of used.filter((r) => r.used === true)) {
		const key = `${row.kind}:${row.name}`;
		usedKeys.add(key);
		const rule = ruleFor(row);
		if (!rule) {
			findings.push({ where: key, problem: "used item has no classification" });
			continue;
		}
		findings.push(
			...shapeFindings(rule, key),
			...symbolFindings(rule, index, key),
		);
		rows.push(classRow(row, rule, index));
	}
	for (const key of Object.keys(RULES)) {
		if (!usedKeys.has(key)) {
			findings.push({ where: key, problem: "classified item is not used" });
		}
	}
	return { rows, findings };
}

function tally(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const value = String(row[field]);
		out[value] = (out[value] ?? 0) + 1;
	}
	return out;
}

interface BuildInfo {
	values: Record<string, { value: string }>;
}

/** Totals by provider, host-owned capabilities largest first, and needed features. */
export function classificationSummary(
	rows: Row[],
	release: Row[],
	buildInfo: BuildInfo,
) {
	const byKind: Record<string, Record<string, number>> = {};
	for (const row of rows) {
		const kind = String(row.kind);
		byKind[kind] ??= {};
		const k = byKind[kind];
		k[String(row.provider)] = (k[String(row.provider)] ?? 0) + 1;
	}
	const owned = rows.filter((r) => r.provider === "host-owned");
	const capabilities = Object.entries(tally(owned, "capability"))
		.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
		.map(([capability, items]) => ({ capability, items }));
	const features = release
		.filter((r) => r.kind === "feature")
		.map((r) => {
			const name = String(r.name);
			const neededBy = rows.filter((c) =>
				(c.features as string[]).includes(name),
			).length;
			return {
				build_info_key: r.value_type,
				feature: name,
				needed_by: neededBy,
				present: buildInfo.values[String(r.value_type)]?.value === "true",
			};
		});
	return {
		by_kind: byKind,
		features,
		host_owned_capabilities: capabilities,
		providers: tally(rows, "provider"),
		rows: rows.length,
	};
}

/**
 * Each called embedder function and each other used item has exactly one
 * classification row, and no row classifies an item the app does not use.
 */
export function coverageFindings(used: Row[], classRows: Row[]): Finding[] {
	const findings: Finding[] = [];
	const counts = new Map<string, number>();
	for (const row of classRows) {
		const key = `${row.kind}:${row.name}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const usedKeys = new Set<string>();
	for (const row of used.filter((r) => r.used === true)) {
		const key = `${row.kind}:${row.name}`;
		usedKeys.add(key);
		const n = counts.get(key) ?? 0;
		if (n !== 1)
			findings.push({ where: key, problem: `${n} classification rows` });
	}
	for (const key of counts.keys()) {
		if (!usedKeys.has(key))
			findings.push({ where: key, problem: "classified but not used" });
	}
	return findings;
}

/**
 * Every `library` row names symbols the released headers declare, every
 * `host-callback` row names a released effect option, and every `host-owned`
 * row names a capability.
 */
export function releaseFindings(classRows: Row[], release: Row[]): Finding[] {
	const index = releaseIndex(release);
	return classRows.flatMap((row) => rowReleaseFindings(row, index));
}

function namedFindings(row: Row, known: Set<string>): Finding[] {
	const where = String(row.id);
	const named = row.replacement as string[];
	const out: Finding[] =
		named.length === 0 ? [{ where, problem: "names nothing" }] : [];
	for (const symbol of named.filter((s) => !known.has(s))) {
		out.push({ where, problem: `${symbol} is not released` });
	}
	return out;
}

function rowReleaseFindings(row: Row, index: ReleaseIndex): Finding[] {
	const where = String(row.id);
	const out: Finding[] = [];
	if (row.provider === "library")
		out.push(...namedFindings(row, index.symbols));
	else if (row.provider === "host-callback") {
		out.push(...namedFindings(row, index.effects));
	} else if (typeof row.capability !== "string") {
		out.push({ where, problem: "host-owned without a capability" });
	}
	for (const symbol of (row.uses as string[]).filter(
		(s) => !index.symbols.has(s),
	)) {
		out.push({ where, problem: `${symbol} is not released` });
	}
	return out;
}
