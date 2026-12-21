// Compare pristine Ghostty with YEN 1.313 and write the Ghostty feature-baseline
// acceptance set (`_docs/16-rebuild.md` → Ghostty feature baseline).
//
// Every Ghostty item that YEN lacks, hides or changes gets exactly one row with
// what a user loses or gains, a recommendation and a decision; identical items
// and YEN-only items are counted in the summary. A gap with no judgment in
// `23-baseline-judgments.ts`, or a judgment that names no gap, fails the run.
// `tests/192-rebuild-ghostty-baseline.test.ts` reruns this comparison on the
// committed rows and checks the backlog section in `_docs/todos.md`. An
// opted-out row takes its status from `122-baseline-judges.ts`, which reads the
// committed records of the signed candidate and of 1.313.
//
// Usage: bun scripts/rebuild/22-baseline-compare.ts [--check]
//   --check compares the rows and the summary with the committed bytes and
//   names each row whose committed status differs from its judge.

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
import {
	type BaselineEvidence,
	baselineEvidence,
	gapOutcome,
	statusFindings,
} from "./122-baseline-judges";
import { REPO_ROOT } from "./lib/host";
import { adoptedThemeOutcome } from "./lib/theme-set";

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

/** The status of a row: an opted-out row's and an adopted theme row's from its judge, any other open row's pending. */
function outcomeFields(
	pair: Pair,
	decision: string,
	ev: BaselineEvidence,
): Row {
	if (decision === "not-applicable")
		return { candidate_evidence: null, status: "not-applicable" };
	// The adopted theme set is judged by 117-theme-set.ts (`lib/theme-set.ts`).
	if (decision === "adopt" && pair.surface === "theme")
		return { ...adoptedThemeOutcome(pair.g) };
	if (decision !== "opted-out")
		return { candidate_evidence: null, status: "pending" };
	return {
		...gapOutcome({ surface: pair.surface, decision }, pair.y, pair.g, ev),
	};
}

function gapRow(pair: Pair, j: Judgment, ev: BaselineEvidence): Row {
	const na = j.recommendation === "not-applicable";
	const decision = j.decision ?? (na ? "not-applicable" : "open");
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
		decision,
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
		...outcomeFields(pair, na ? "not-applicable" : decision, ev),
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
	evidence: BaselineEvidence = baselineEvidence(),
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
		rows.push(gapRow(pair, j, evidence));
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

/** The decisions that need a backlog line; the line carries the same word. */
const BACKLOG_MARKS = ["open", "adopt"] as const;
export type BacklogMark = (typeof BACKLOG_MARKS)[number];

export interface BacklogLine {
	line: string;
	mark: BacklogMark;
	ids: string[];
}

const BACKLOG_TOKEN =
	/GFB-[a-z-]+\.\*|GFB-[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]/g;

/** The backlog section: each line marked `Decision: open` or `Decision: adopt` and the row IDs it names. */
export function backlogLines(markdown: string): BacklogLine[] {
	const start = markdown.indexOf(`\n${BACKLOG_HEADING}\n`);
	if (start < 0) return [];
	const rest = markdown.slice(start + BACKLOG_HEADING.length + 2);
	const end = rest.search(/\n(?:#{1,4} |---)/);
	const section = end < 0 ? rest : rest.slice(0, end);
	const lines: BacklogLine[] = [];
	for (const line of section.split("\n")) {
		const mark = /Decision: (open|adopt)\b/.exec(line)?.[1] as
			| BacklogMark
			| undefined;
		if (!mark) continue;
		const ids = [...line.matchAll(BACKLOG_TOKEN)].map((m) => m[0]);
		lines.push({ line, mark, ids });
	}
	return lines;
}

/** `GFB-<surface>.*` names every row of that surface with the line's decision; any other token names itself. */
function expandFamily(token: string, mark: BacklogMark, gaps: Row[]): string[] {
	if (!token.endsWith(".*")) return [token];
	const surface = token.slice(4, -2);
	return gaps
		.filter((r) => r.surface === surface && r.decision === mark)
		.map((r) => String(r.id));
}

function nameToken(
	token: string,
	mark: BacklogMark,
	gaps: Row[],
	decisions: Map<string, string>,
	named: Map<string, number>,
): string[] {
	const expanded = expandFamily(token, mark, gaps);
	const wrong = `which is not an ${mark} comparison row`;
	if (expanded.length === 0) return [`backlog names ${token}, ${wrong}`];
	const findings: string[] = [];
	for (const id of expanded) {
		if (decisions.get(id) === mark) named.set(id, (named.get(id) ?? 0) + 1);
		else findings.push(`backlog names ${id}, ${wrong}`);
	}
	return findings;
}

/**
 * A row whose decision is `open` or `adopt` is named by exactly one backlog
 * line with that mark, and a line names no other row. An `adopted`,
 * `opted-out` or `not-applicable` row needs no line.
 */
export function backlogFindings(markdown: string, gaps: Row[]): string[] {
	const decisions = new Map(
		gaps.map((r) => [String(r.id), String(r.decision)]),
	);
	const named = new Map<string, number>();
	const findings: string[] = [];
	for (const { line, mark, ids } of backlogLines(markdown)) {
		if (ids.length === 0)
			findings.push(`backlog line names no row: ${line.slice(0, 80)}`);
		for (const token of ids)
			findings.push(...nameToken(token, mark, gaps, decisions, named));
	}
	for (const [id, decision] of decisions) {
		if (!BACKLOG_MARKS.some((mark) => mark === decision)) continue;
		const n = named.get(id) ?? 0;
		if (n !== 1)
			findings.push(`${decision} row ${id} is named by ${n} backlog lines`);
	}
	return findings;
}

/** Each opted-out judgment names one row of the 04-security.md baseline table, and that row says `Opted out`. */
export function optOutFindings(
	markdown: string,
	judgments: Judgment[],
): string[] {
	const start = markdown.indexOf("\n### Ghostty Feature Baseline\n");
	const section = start < 0 ? "" : markdown.slice(start + 1);
	const end = section.indexOf("\n### ");
	const lines = (end < 0 ? section : section.slice(0, end)).split("\n");
	return judgments
		.filter((j) => j.decision === "opted-out")
		.flatMap((j) => {
			if (!j.table)
				return [`opt-out ${j.ids?.[0] ?? j.surface} names no table row`];
			const n = lines.filter((l) =>
				l.startsWith(`| ${j.table} | Opted out | `),
			).length;
			return n === 1
				? []
				: [`opt-out ${j.table} has ${n} rows in the baseline table`];
		});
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

/** Each committed file that differs from what the comparison gives, with each row whose status differs. */
export function gapCheckFindings(result: Result, root = REPO_ROOT): string[] {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	const rows = statusFindings(
		GAPS_SET,
		read(GAPS_SET),
		canonicalJsonl(result.rows),
	);
	const sum = canonicalJson(summary(result));
	return read(SUMMARY) === sum
		? rows
		: [...rows, `${SUMMARY} is stale: run its generator`];
}

function main(): void {
	const check = process.argv.includes("--check");
	const { ghostty, yen } = readSides();
	const result = buildGapRows(ghostty, yen);
	const findings = check ? gapCheckFindings(result) : [];
	for (const problem of [...result.problems, ...findings])
		console.error(`FAIL ${problem}`);
	if (result.problems.length > 0 || findings.length > 0) process.exit(1);
	const ctx = machinePrivacyContext();
	for (const [path, text] of [
		[GAPS_SET, canonicalJsonl(result.rows)],
		[SUMMARY, canonicalJson(summary(result))],
	] as const) {
		const found = privacyFindings(text, path, ctx);
		if (found.length > 0)
			throw new Error(`${path}: ${found.map((f) => f.problem).join(", ")}`);
		if (!check) writeFileSync(join(REPO_ROOT, path), text);
	}
	const t = summary(result).totals as Record<string, number>;
	const passed = result.rows.filter((r) => r.status === "pass").length;
	console.log(
		`RAN|baseline-compare|rows=${result.rows.length} identical=${t.identical} branded=${t.branded} lacks=${t.lacks} hides=${t.hides} changes=${t.changes} yen-only=${t["yen-only"]} pass=${passed}${check ? " stale=0" : ""}`,
	);
}

if (import.meta.main) main();
