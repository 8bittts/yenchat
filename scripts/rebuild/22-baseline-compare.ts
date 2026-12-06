// Compare pristine Ghostty with YEN 1.313 and write the Ghostty feature-baseline
// acceptance set (`_docs/16-rebuild.md` → Ghostty feature baseline).
//
// Every Ghostty item that YEN lacks, hides or changes gets exactly one row with
// what a user loses or gains, a recommendation and a decision; identical items
// and YEN-only items are counted in the summary. A gap with no judgment in
// `23-baseline-judgments.ts`, or a judgment that names no gap, fails the run.
// `tests/192-rebuild-ghostty-baseline.test.ts` reruns this comparison on the
// committed rows and checks the backlog section in `_docs/todos.md`.
//
// Usage: bun scripts/rebuild/22-baseline-compare.ts

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	type Row,
} from "../lib/rebuild-data";
import {
	brandNormalize,
	GHOSTTY_SET,
	itemKey,
	SURFACE_OWNER,
	SURFACES,
	type Surface,
	YEN_SET,
} from "./20-baseline-capture";
import { JUDGMENTS, type Judgment } from "./23-baseline-judgments";
import { REPO_ROOT } from "./lib/host";

export const GAPS_SET = "rebuild/rows/ghostty-baseline.jsonl";
export const SUMMARY = "rebuild/ghostty-baseline-summary.json";
export const BACKLOG_HEADING = "### Ghostty feature baseline decisions";

export type Gap = "lacks" | "hides" | "changes";
export type Outcome = Gap | "identical" | "branded" | "yen-only";

/** Config keys whose value is a protocol identity, so a brand rename is a change. */
const BRAND_SENSITIVE = new Set(["config.term"]);

/** The comparison key both sides share: surface plus the brand-normalized name. */
export function keyOf(row: Row): string {
	return itemKey(row.surface as Surface, String(row.name));
}

function index(rows: Row[]): Map<string, Row> {
	return new Map(rows.map((row) => [keyOf(row), row]));
}

function norm(value: unknown): string {
	return brandNormalize(
		value === null || value === undefined ? "" : String(value),
	);
}

/** A menu item YEN renamed: the only item on each side with this action selector. */
function renamedMenuItem(
	g: Row,
	yen: Map<string, Row>,
	gh: Map<string, Row>,
): Row | undefined {
	if (g.surface !== "menu" || !g.value) return undefined;
	const same = (rows: Iterable<Row>) =>
		[...rows].filter((r) => r.surface === "menu" && r.value === g.value);
	const ys = same(yen.values()).filter((y) => !gh.has(keyOf(y)));
	return same(gh.values()).length === 1 && ys.length === 1 ? ys[0] : undefined;
}

/** What YEN does with one Ghostty item. */
export function classify(g: Row, y: Row | undefined, key: string): Outcome {
	if (!y) return "lacks";
	if (g.reachable === true && y.reachable !== true) return "hides";
	if (g.reachable !== true) return "identical";
	if (norm(g.value) !== norm(y.value)) return "changes";
	if (g.documented === true && y.documented === false) return "changes";
	if (String(g.value ?? "") === String(y.value ?? "")) return "identical";
	return BRAND_SENSITIVE.has(key) ? "changes" : "branded";
}

export interface Pair {
	key: string;
	surface: Surface;
	gap: Gap;
	g?: Row | undefined;
	y?: Row | undefined;
}

export interface Comparison {
	pairs: Pair[];
	counts: Record<string, Record<Outcome | "ghostty" | "yen", number>>;
}

function emptyCounts(): Record<Outcome | "ghostty" | "yen", number> {
	return {
		ghostty: 0,
		yen: 0,
		identical: 0,
		branded: 0,
		lacks: 0,
		hides: 0,
		changes: 0,
		"yen-only": 0,
	};
}

function bump(
	counts: Comparison["counts"],
	surface: string,
	field: string,
): void {
	const tally = counts[surface] as Record<string, number>;
	tally[field] = (tally[field] ?? 0) + 1;
}

function isGap(outcome: Outcome): outcome is Gap {
	return outcome === "lacks" || outcome === "hides" || outcome === "changes";
}

/** Pair each Ghostty item with YEN's item of the same key, or with a renamed menu item. */
function pairGhostty(
	gh: Map<string, Row>,
	yn: Map<string, Row>,
	counts: Comparison["counts"],
	used: Set<string>,
): Pair[] {
	const pairs: Pair[] = [];
	for (const [key, g] of gh) {
		const surface = g.surface as Surface;
		bump(counts, surface, "ghostty");
		const y = yn.get(key) ?? renamedMenuItem(g, yn, gh);
		if (y) used.add(keyOf(y));
		const outcome = y && !yn.has(key) ? "changes" : classify(g, y, key);
		bump(counts, surface, outcome);
		if (isGap(outcome)) pairs.push({ key, surface, gap: outcome, g, y });
	}
	return pairs;
}

function pairYenOnly(
	yn: Map<string, Row>,
	counts: Comparison["counts"],
	used: Set<string>,
): Pair[] {
	const pairs: Pair[] = [];
	for (const [key, y] of yn) {
		const surface = y.surface as Surface;
		bump(counts, surface, "yen");
		if (used.has(key)) continue;
		const takesKey = surface === "default-keybind";
		bump(counts, surface, takesKey ? "changes" : "yen-only");
		if (takesKey) pairs.push({ key, surface, gap: "changes", y });
	}
	return pairs;
}

/** Pair every Ghostty item with YEN's, and every YEN-only default keybind with Ghostty's free key. */
export function compareSides(ghostty: Row[], yen: Row[]): Comparison {
	const gh = index(ghostty);
	const yn = index(yen);
	const counts: Comparison["counts"] = {};
	for (const surface of SURFACES) counts[surface] = emptyCounts();
	const used = new Set<string>();
	const pairs = [
		...pairGhostty(gh, yn, counts, used),
		...pairYenOnly(yn, counts, used),
	];
	return { pairs: pairs.sort((a, b) => (a.key < b.key ? -1 : 1)), counts };
}

const SURFACE_CHECK: Record<Surface, string> = {
	config: "automated",
	"config-value": "signed-app",
	"keybind-action": "automated",
	"default-keybind": "automated",
	menu: "signed-app",
	palette: "signed-app",
	"app-intent": "signed-app",
	applescript: "signed-app",
	cli: "automated",
	theme: "automated",
};

function describe(row: Row | undefined): string | null {
	if (!row) return null;
	const value =
		row.value === null ? "" : ` = ${String(row.value).split("\n").join(" | ")}`;
	const hidden = row.reachable === true ? "" : " (not reachable)";
	return `${row.name}${value}${hidden}`.slice(0, 400);
}

/** The first judgment whose IDs or family match a pair; explicit IDs win. */
export function judgmentFor(
	pair: Pair,
	judgments: Judgment[],
): Judgment | undefined {
	const id = `GFB-${pair.key}`;
	return (
		judgments.find((j) => j.ids?.includes(id)) ??
		judgments.find(
			(j) => !j.ids && j.surface === pair.surface && j.gap === pair.gap,
		)
	);
}

function gapRow(pair: Pair, j: Judgment): Row {
	const na = j.recommendation === "not-applicable";
	const yenSide = pair.y
		? `rebuild/rows/baseline-yen.jsonl#${pair.y.id}`
		: null;
	const evidence = [pair.g?.evidence, pair.y?.evidence].includes(
		"source-inspected",
	)
		? "source-inspected"
		: "executed";
	return {
		id: `GFB-${pair.key}`,
		owner: SURFACE_OWNER[pair.surface],
		evidence,
		surface: pair.surface,
		gap: pair.gap,
		ghostty_id: pair.g?.id ?? null,
		yen_id: pair.y?.id ?? null,
		ghostty:
			describe(pair.g) ?? "No binding: the key goes to the terminal program",
		yen: describe(pair.y),
		user_effect: j.user_effect,
		recommendation: j.recommendation,
		reasoning: j.reasoning,
		decision: j.decision ?? (na ? "not-applicable" : "open"),
		fixture: na
			? null
			: `Pristine Ghostty at the engine pin and YEN 1.313, each from an empty environment (${pair.surface})`,
		expected: na
			? null
			: "The rebuild keeps what YEN 1.313 ships until the operator answers; adopt makes it match Ghostty, opt-out records a baseline table row",
		check: na ? null : SURFACE_CHECK[pair.surface],
		...(na ? { reason: j.reasoning } : {}),
		reference_evidence:
			yenSide ?? `rebuild/rows/baseline-ghostty.jsonl#${pair.g?.id}`,
		candidate_evidence: null,
		status: na ? "not-applicable" : "pending",
	};
}

export interface Result {
	rows: Row[];
	problems: string[];
	comparison: Comparison;
}

/** Build the acceptance rows; a gap with no judgment or an unused judgment is a problem. */
export function buildGapRows(
	ghostty: Row[],
	yen: Row[],
	judgments: Judgment[] = JUDGMENTS,
): Result {
	const comparison = compareSides(ghostty, yen);
	const problems: string[] = [];
	const usedJudgments = new Set<Judgment>();
	const rows: Row[] = [];
	for (const pair of comparison.pairs) {
		const j = judgmentFor(pair, judgments);
		if (!j) {
			problems.push(
				`GFB-${pair.key} (${pair.surface} ${pair.g?.name ?? pair.y?.name}): ${pair.gap} with no judgment`,
			);
			continue;
		}
		usedJudgments.add(j);
		rows.push(gapRow(pair, j));
	}
	for (const j of judgments) {
		if (!usedJudgments.has(j))
			problems.push(`judgment "${j.reasoning.slice(0, 60)}" matches no gap`);
	}
	return { rows, problems, comparison };
}

/**
 * Coverage of the committed comparison: every Ghostty item matches YEN or has
 * exactly one row, every YEN default keybind that takes a key has one row, and
 * a matched item has none.
 */
export function coverageFindings(
	ghostty: Row[],
	yen: Row[],
	gaps: Row[],
): string[] {
	const { pairs } = compareSides(ghostty, yen);
	const needed = new Map(pairs.map((p) => [`GFB-${p.key}`, p]));
	const byId = new Map<string, number>();
	for (const row of gaps)
		byId.set(String(row.id), (byId.get(String(row.id)) ?? 0) + 1);
	const findings: string[] = [];
	for (const [id, pair] of needed) {
		const n = byId.get(id) ?? 0;
		const name = pair.g?.name ?? pair.y?.name;
		if (n !== 1)
			findings.push(
				`${pair.surface} ${name}: YEN ${pair.gap} it and ${n} comparison rows name ${id}`,
			);
		const row = gaps.find((r) => r.id === id);
		if (row && row.gap !== pair.gap)
			findings.push(`${id}: row says ${row.gap}, comparison says ${pair.gap}`);
	}
	for (const id of byId.keys()) {
		if (!needed.has(id))
			findings.push(`${id}: comparison row for an item YEN matches`);
	}
	return findings;
}

/** The backlog section: each line that says `Decision: open` and the row IDs it names. */
export function backlogLines(
	markdown: string,
): { line: string; ids: string[] }[] {
	const start = markdown.indexOf(`\n${BACKLOG_HEADING}\n`);
	if (start < 0) return [];
	const rest = markdown.slice(start + BACKLOG_HEADING.length + 2);
	const end = rest.search(/\n(?:#{1,4} |---)/);
	const section = end < 0 ? rest : rest.slice(0, end);
	return section
		.split("\n")
		.filter((line) => line.includes("Decision: open"))
		.map((line) => ({
			line,
			ids: [
				...line.matchAll(
					/GFB-[a-z-]+\.\*|GFB-[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]/g,
				),
			].map((m) => m[0]),
		}));
}

/** `GFB-<surface>.*` names every open row of that surface; any other token names itself. */
function expandFamily(token: string, gaps: Row[]): string[] {
	if (!token.endsWith(".*")) return [token];
	const surface = token.slice(4, -2);
	return gaps
		.filter((r) => r.surface === surface && r.decision === "open")
		.map((r) => String(r.id));
}

function nameToken(
	token: string,
	gaps: Row[],
	open: Set<string>,
	named: Map<string, number>,
): string[] {
	const expanded = expandFamily(token, gaps);
	const findings: string[] = [];
	if (expanded.length === 0)
		findings.push(
			`backlog names ${token}, which is not an open comparison row`,
		);
	for (const id of expanded) {
		named.set(id, (named.get(id) ?? 0) + 1);
		if (!open.has(id))
			findings.push(`backlog names ${id}, which is not an open comparison row`);
	}
	return findings;
}

function countNamed(
	lines: { line: string; ids: string[] }[],
	gaps: Row[],
	open: Set<string>,
): { named: Map<string, number>; findings: string[] } {
	const named = new Map<string, number>();
	const findings: string[] = [];
	for (const { line, ids } of lines) {
		if (ids.length === 0)
			findings.push(`backlog line names no row: ${line.slice(0, 80)}`);
		for (const token of ids)
			findings.push(...nameToken(token, gaps, open, named));
	}
	return { named, findings };
}

/** Every open row is named by exactly one backlog line, and every named ID is an open row. */
export function backlogFindings(markdown: string, gaps: Row[]): string[] {
	const open = new Set(
		gaps.filter((r) => r.decision === "open").map((r) => String(r.id)),
	);
	const lines = backlogLines(markdown);
	const { named, findings } = countNamed(lines, gaps, open);
	if (lines.length === 0)
		findings.unshift(`no "Decision: open" lines under ${BACKLOG_HEADING}`);
	for (const id of open) {
		const n = named.get(id) ?? 0;
		if (n !== 1) findings.push(`open row ${id} is named by ${n} backlog lines`);
	}
	return findings;
}

function readRows(path: string): Row[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

export function readSides(): { ghostty: Row[]; yen: Row[] } {
	return { ghostty: readRows(GHOSTTY_SET), yen: readRows(YEN_SET) };
}

export function summary(result: Result): Record<string, unknown> {
	const totals = emptyCounts() as Record<string, number>;
	for (const tally of Object.values(result.comparison.counts)) {
		for (const [k, v] of Object.entries(tally))
			totals[k] = (totals[k] ?? 0) + v;
	}
	const decisions: Record<string, number> = {};
	for (const row of result.rows)
		decisions[String(row.decision)] =
			(decisions[String(row.decision)] ?? 0) + 1;
	return {
		schema: 1,
		per_surface: result.comparison.counts,
		totals,
		rows: result.rows.length,
		decisions,
	};
}

function main(): void {
	const { ghostty, yen } = readSides();
	const result = buildGapRows(ghostty, yen);
	if (result.problems.length > 0) {
		for (const problem of result.problems) console.error(`FAIL ${problem}`);
		process.exit(1);
	}
	const ctx = machinePrivacyContext();
	for (const [path, text] of [
		[GAPS_SET, canonicalJsonl(result.rows)],
		[SUMMARY, canonicalJson(summary(result))],
	] as const) {
		const findings = privacyFindings(text, path, ctx);
		if (findings.length > 0)
			throw new Error(`${path}: ${findings.map((f) => f.problem).join(", ")}`);
		writeFileSync(join(REPO_ROOT, path), text);
	}
	const t = summary(result).totals as Record<string, number>;
	console.log(
		`RAN|baseline-compare|rows=${result.rows.length} identical=${t.identical} branded=${t.branded} lacks=${t.lacks} hides=${t.hides} changes=${t.changes} yen-only=${t["yen-only"]}`,
	);
}

if (import.meta.main) main();
