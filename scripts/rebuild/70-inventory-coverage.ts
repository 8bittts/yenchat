// Check that the authored inventory groups cover the generated source and
// bundle facts (`_docs/16-rebuild.md` → Authored inventory), and write the
// summary record of member counts.
//
// Every row of the six fact sets must belong to exactly one group; every group
// must match at least one row; every cited acceptance, classification and
// release ID must exist; a `retire` names one allowed reason and a `replace`
// names the documented library pattern. The summary record must equal the
// counts computed from the rules. The check fails closed: an empty fact set,
// an empty group set or a missing summary is a finding, not a pass.
// `tests/197-rebuild-inventory.test.ts` runs the same check.
//
// Usage: bun scripts/rebuild/70-inventory-coverage.ts [--write] [--format]
//   --write   rewrites rebuild/inventory-summary.json from the rules.
//   --format  rewrites the authored sets in canonical form after a hand edit.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	readRegistry,
} from "../lib/rebuild-data";
import { GROUP_RETIRE_REASON } from "../lib/rebuild-decisions";
import { writeChecked } from "./lib/checked-write";

/** The generated fact sets the inventory must partition. */
export const FACT_SETS = [
	"source-files",
	"source-dependencies",
	"change-inputs",
	"bundle-paths",
	"bundle-info-plist",
	"bundle-entitlements",
];
export const GROUP_SET = "inventory-groups";
export const INVENTORY_ACCEPTANCE_SET = "inventory-acceptance";
export const SUMMARY_PATH = "rebuild/inventory-summary.json";

/** The sets whose rows may be cited as acceptance. */
export const ACCEPTANCE_SETS = [
	"entry-sessions",
	"entry-workspace",
	"entry-shell-cli",
	"entry-privacy",
	"entry-identity",
	"ghostty-baseline",
	"upstream-vt",
	INVENTORY_ACCEPTANCE_SET,
];
export const CLASSIFICATION_SET = "engine-classification";
export const RELEASE_SET = "vt-release";

/** The only reasons the plan allows for retiring an item. */
export const RETIRE_REASONS = [
	"build-workaround",
	"brand-rewrite",
	"below-upgrade-floor",
	"archived-code",
	"duplicate-path",
	"not-in-product",
	GROUP_RETIRE_REASON,
];

/** A classification row names a library pattern only when the library provides it. */
const PATTERN_PROVIDERS = new Set(["library", "host-callback"]);

export interface InventoryData {
	facts: Map<string, Row[]>;
	groups: Row[];
	acceptance: Map<string, Row>;
	classification: Map<string, Row>;
	release: Set<string>;
}

type Pattern = string | boolean | null | { empty: true };
type Clause = Record<string, Pattern | Pattern[]>;

export interface Rule {
	set: string;
	where: Clause;
	except?: Clause[];
}

function globRegExp(glob: string): RegExp {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const char = glob[i] as string;
		if (char === "*" && glob[i + 1] === "*") {
			out += ".*";
			i++;
		} else if (char === "*") {
			out += "[^/]*";
		} else {
			out += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${out}$`);
}

const globCache = new Map<string, RegExp>();

function matchString(pattern: string, value: unknown): boolean {
	if (typeof value !== "string") return false;
	if (!pattern.includes("*")) return pattern === value;
	let re = globCache.get(pattern);
	if (!re) {
		re = globRegExp(pattern);
		globCache.set(pattern, re);
	}
	return re.test(value);
}

function matchScalar(pattern: Pattern, value: unknown): boolean {
	if (pattern === null) return value === null;
	if (typeof pattern === "boolean") return value === pattern;
	if (typeof pattern === "object") return false;
	return matchString(pattern, value);
}

/** An array field matches when any element matches; `{ "empty": true }` matches an empty array. */
function matchPattern(pattern: Pattern, value: unknown): boolean {
	if (pattern !== null && typeof pattern === "object") {
		return Array.isArray(value) && value.length === 0;
	}
	if (Array.isArray(value)) {
		return value.some((item) => matchScalar(pattern, item));
	}
	return matchScalar(pattern, value);
}

function matchClause(clause: Clause, row: Row): boolean {
	return Object.entries(clause).every(([field, pattern]) => {
		const options = Array.isArray(pattern) ? pattern : [pattern];
		return options.some((option) => matchPattern(option, row[field]));
	});
}

/** Whether one rule claims one row of one fact set. */
export function ruleMatches(rule: Rule, set: string, row: Row): boolean {
	if (rule.set !== set || !matchClause(rule.where, row)) return false;
	return !(rule.except ?? []).some((clause) => matchClause(clause, row));
}

function groupRules(group: Row): Rule[] {
	return Array.isArray(group.rules) ? (group.rules as Rule[]) : [];
}

function patternShapeOk(pattern: unknown): boolean {
	if (pattern === null || typeof pattern === "boolean") return true;
	if (typeof pattern === "string") return pattern.length > 0;
	if (typeof pattern === "object" && !Array.isArray(pattern)) {
		const keys = Object.keys(pattern as object);
		return keys.length === 1 && (pattern as { empty?: unknown }).empty === true;
	}
	return false;
}

function clauseShapeOk(clause: unknown): boolean {
	if (clause === null || typeof clause !== "object" || Array.isArray(clause))
		return false;
	return Object.values(clause).every((pattern) =>
		Array.isArray(pattern)
			? pattern.length > 0 && pattern.every(patternShapeOk)
			: patternShapeOk(pattern),
	);
}

function ruleShapeFindings(group: Row): Finding[] {
	const where = String(group.id);
	const rules = group.rules;
	if (!Array.isArray(rules) || rules.length === 0) {
		return [{ where, problem: "group has no rules" }];
	}
	const findings: Finding[] = [];
	for (const rule of rules as Rule[]) {
		if (!FACT_SETS.includes(rule?.set)) {
			findings.push({ where, problem: `rule names unknown set ${rule?.set}` });
		}
		const clauses = [rule?.where, ...(rule?.except ?? [])];
		if (!clauses.every(clauseShapeOk)) {
			findings.push({ where, problem: "rule has a malformed clause" });
		}
	}
	return findings;
}

/** The group IDs that claim each fact row, keyed by `<set>:<row id>`. */
export function memberships(data: InventoryData): Map<string, string[]> {
	const claims = new Map<string, string[]>();
	for (const [set, rows] of data.facts) {
		for (const row of rows) {
			const ids = data.groups
				.filter((group) =>
					groupRules(group).some((rule) => ruleMatches(rule, set, row)),
				)
				.map((group) => String(group.id));
			claims.set(`${set}:${row.id}`, ids);
		}
	}
	return claims;
}

function partitionFindings(
	data: InventoryData,
	claims: Map<string, string[]>,
): Finding[] {
	const findings: Finding[] = [];
	const used = new Set<string>();
	for (const [key, ids] of claims) {
		for (const id of ids) used.add(id);
		if (ids.length === 0) {
			findings.push({ where: key, problem: "no group matches this row" });
		} else if (ids.length > 1) {
			findings.push({
				where: key,
				problem: `matched by ${ids.length} groups: ${ids.join(", ")}`,
			});
		}
	}
	for (const group of data.groups) {
		if (!used.has(String(group.id))) {
			findings.push({
				where: String(group.id),
				problem: "group matches no fact row",
			});
		}
	}
	return findings;
}

function nonEmptyText(value: unknown): boolean {
	return typeof value === "string" && value.trim().length > 0;
}

function textFindings(group: Row): Finding[] {
	const where = String(group.id);
	return ["behavior", "caller"]
		.filter((field) => !nonEmptyText(group[field]))
		.map((field) => ({ where, problem: `empty ${field}` }));
}

function acceptanceFindings(group: Row, data: InventoryData): Finding[] {
	const where = String(group.id);
	const cited = Array.isArray(group.acceptance) ? group.acceptance : [];
	const findings: Finding[] = cited
		.filter((id) => !data.acceptance.has(String(id)))
		.map((id) => ({ where, problem: `cites unknown acceptance ${id}` }));
	if (cited.length === 0 && !nonEmptyText(group.drop)) {
		findings.push({
			where,
			problem: "no acceptance and no recorded decision to drop",
		});
	}
	return findings;
}

/** `product-decision` and a named decision go together; the validator checks the decision itself. */
function decisionReasonFindings(group: Row): Finding[] {
	const where = String(group.id);
	const named = typeof group.retirement === "string";
	if (group.retire_reason === GROUP_RETIRE_REASON && !named)
		return [
			{
				where,
				problem: `retire_reason ${GROUP_RETIRE_REASON} without a decision`,
			},
		];
	if (named && group.retire_reason !== GROUP_RETIRE_REASON)
		return [
			{
				where,
				problem: `names decision ${String(group.retirement)}, so its retire_reason must be ${GROUP_RETIRE_REASON}`,
			},
		];
	return [];
}

function retireFindings(group: Row): Finding[] {
	const where = String(group.id);
	const findings: Finding[] = decisionReasonFindings(group);
	const reason = group.retire_reason;
	if (group.disposition === "retire") {
		if (!RETIRE_REASONS.includes(String(reason))) {
			findings.push({
				where,
				problem: `retire without an allowed reason (${JSON.stringify(reason ?? null)})`,
			});
		}
	} else if (reason !== undefined) {
		findings.push({
			where,
			problem: "retire_reason on a group that is not retire",
		});
	}
	return findings;
}

function patternIdFinding(id: string, data: InventoryData): string | null {
	if (id.startsWith("ESR-")) {
		return data.release.has(id) ? null : `cites unknown release item ${id}`;
	}
	const row = data.classification.get(id);
	if (!row) return `cites unknown pattern ${id}`;
	if (!PATTERN_PROVIDERS.has(String(row.provider))) {
		return `cites ${id}, which the library does not provide (${row.provider})`;
	}
	return null;
}

function replaceFindings(group: Row, data: InventoryData): Finding[] {
	const where = String(group.id);
	const pattern = Array.isArray(group.pattern) ? group.pattern : [];
	if (group.disposition !== "replace") {
		return group.pattern === undefined
			? []
			: [{ where, problem: "pattern on a group that is not replace" }];
	}
	if (pattern.length === 0) {
		return [{ where, problem: "replace without a library pattern" }];
	}
	return pattern
		.map((id) => patternIdFinding(String(id), data))
		.filter((problem): problem is string => problem !== null)
		.map((problem) => ({ where, problem }));
}

function unusedAcceptanceFindings(data: InventoryData): Finding[] {
	const cited = new Set(
		data.groups.flatMap((group) =>
			Array.isArray(group.acceptance) ? group.acceptance.map(String) : [],
		),
	);
	return [...data.acceptance.keys()]
		.filter((id) => id.startsWith("IAC-") && !cited.has(id))
		.map((id) => ({
			where: id,
			problem: "no group cites this acceptance row",
		}));
}

function emptyFindings(data: InventoryData): Finding[] {
	const findings: Finding[] = [];
	for (const set of FACT_SETS) {
		if ((data.facts.get(set) ?? []).length === 0) {
			findings.push({ where: set, problem: "empty fact set" });
		}
	}
	if (data.groups.length === 0) {
		findings.push({ where: GROUP_SET, problem: "no inventory groups" });
	}
	return findings;
}

/** Every way the authored groups can fail to partition and justify the facts. */
export function coverageFindings(data: InventoryData): Finding[] {
	const findings = emptyFindings(data);
	for (const group of data.groups) {
		findings.push(
			...ruleShapeFindings(group),
			...textFindings(group),
			...acceptanceFindings(group, data),
			...retireFindings(group),
			...replaceFindings(group, data),
		);
	}
	findings.push(...partitionFindings(data, memberships(data)));
	findings.push(...unusedAcceptanceFindings(data));
	return findings;
}

function increment(counts: Record<string, number>, key: string, by = 1): void {
	counts[key] = (counts[key] ?? 0) + by;
}

/** Member counts per group, per set, per origin and per disposition. */
export function computeSummary(data: InventoryData): Record<string, unknown> {
	const claims = memberships(data);
	const groups: Record<string, Record<string, unknown>> = {};
	const rowsByDisposition: Record<string, number> = {};
	const groupsByDisposition: Record<string, number> = {};
	const rowsBySet: Record<string, number> = {};
	const byId = new Map(data.groups.map((group) => [String(group.id), group]));
	for (const group of data.groups) {
		groups[String(group.id)] = { by_origin: {}, by_set: {}, members: 0 };
		increment(groupsByDisposition, String(group.disposition));
	}
	for (const [set, rows] of data.facts) {
		increment(rowsBySet, set, rows.length);
		for (const row of rows) {
			const ids = claims.get(`${set}:${row.id}`) ?? [];
			if (ids.length !== 1) continue;
			const id = ids[0] as string;
			const entry = groups[id] as {
				by_origin: Record<string, number>;
				by_set: Record<string, number>;
				members: number;
			};
			entry.members++;
			increment(entry.by_set, set);
			increment(entry.by_origin, String(row.origin ?? "none"));
			increment(rowsByDisposition, String(byId.get(id)?.disposition));
		}
	}
	return {
		groups,
		totals: {
			groups: data.groups.length,
			groups_by_disposition: groupsByDisposition,
			rows: Object.values(rowsBySet).reduce((a, b) => a + b, 0),
			rows_by_disposition: rowsByDisposition,
			rows_by_set: rowsBySet,
		},
	};
}

/** The committed summary must equal the counts the rules give. */
export function summaryFindings(
	data: InventoryData,
	committed: string | null,
): Finding[] {
	if (committed === null) {
		return [{ where: SUMMARY_PATH, problem: "missing summary record" }];
	}
	if (committed !== canonicalJson(computeSummary(data))) {
		return [
			{
				where: SUMMARY_PATH,
				problem: "summary counts differ from the counts the rules give",
			},
		];
	}
	return [];
}

/** An added acceptance row's reference must be a file in the checkout; evidence is never invented. */
export function evidenceFindings(root: string, data: InventoryData): Finding[] {
	return [...data.acceptance.values()]
		.filter((row) => String(row.id).startsWith("IAC-"))
		.filter((row) => row.reference_evidence !== null)
		.filter((row) => !existsSync(join(root, String(row.reference_evidence))))
		.map((row) => ({
			where: String(row.id),
			problem: `reference evidence ${row.reference_evidence} does not exist`,
		}));
}

function readRows(root: string, file: string): Row[] {
	const path = join(root, "rebuild", file);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function setRows(root: string, name: string): Row[] {
	const spec = readRegistry(root).sets.find((set) => set.name === name);
	if (!spec) throw new Error(`set ${name} is not registered`);
	return readRows(root, spec.file);
}

function byId(rows: Row[]): Map<string, Row> {
	return new Map(rows.map((row) => [String(row.id), row]));
}

/** The committed facts, groups and citable rows of a checkout. */
export function readInventoryData(root: string): InventoryData {
	return {
		facts: new Map(FACT_SETS.map((set) => [set, setRows(root, set)])),
		groups: setRows(root, GROUP_SET),
		acceptance: byId(ACCEPTANCE_SETS.flatMap((set) => setRows(root, set))),
		classification: byId(setRows(root, CLASSIFICATION_SET)),
		release: new Set(setRows(root, RELEASE_SET).map((row) => String(row.id))),
	};
}

export function readSummary(root: string): string | null {
	const path = join(root, SUMMARY_PATH);
	return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function format(root: string): void {
	for (const name of [GROUP_SET, INVENTORY_ACCEPTANCE_SET]) {
		const spec = readRegistry(root).sets.find((set) => set.name === name);
		if (!spec) throw new Error(`set ${name} is not registered`);
		const path = `rebuild/${spec.file}`;
		writeChecked(path, canonicalJsonl(readRows(root, spec.file)));
	}
}

function receipt(data: InventoryData, findings: number): string {
	const summary = computeSummary(data) as {
		totals: { rows: number; rows_by_disposition: Record<string, number> };
	};
	const by = summary.totals.rows_by_disposition;
	return `groups=${data.groups.length} rows=${summary.totals.rows} keep=${by.keep ?? 0} replace=${by.replace ?? 0} retire=${by.retire ?? 0} findings=${findings}`;
}

function main(): void {
	const root = join(import.meta.dir, "../..");
	if (process.argv.includes("--format")) format(root);
	const data = readInventoryData(root);
	if (process.argv.includes("--write")) {
		writeChecked(SUMMARY_PATH, canonicalJson(computeSummary(data)));
	}
	const findings = [
		...coverageFindings(data),
		...summaryFindings(data, readSummary(root)),
		...evidenceFindings(root, data),
	];
	for (const finding of findings) {
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	}
	if (findings.length > 0) {
		console.error(`FAIL|inventory-coverage|${receipt(data, findings.length)}`);
		process.exit(1);
	}
	console.log(`RAN|inventory-coverage|${receipt(data, 0)}`);
}

if (import.meta.main) main();
