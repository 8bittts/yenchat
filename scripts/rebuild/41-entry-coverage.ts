// Check that the entry-point acceptance matrix covers the generated universe
// (`_docs/16-rebuild.md` → Entry points), and format the authored sets.
//
// Every universe item must be cited by at least one acceptance row or carry
// one `no-contract` exemption with a reason; every citation and every
// exemption must name an item that exists; an exempt item must not also be
// cited. An `entry-ide-flags` row that names a test file must cite only flags
// and words that file passes or asserts as a literal, and a row that names no
// test must say why in `notes`. The check fails closed: an empty universe or
// an empty matrix is a finding, not a pass.
// `tests/194-rebuild-entry-points.test.ts` runs the same check.
//
// Usage: bun scripts/rebuild/41-entry-coverage.ts [--format]
//   --format rewrites the authored sets in canonical form (sorted rows,
//   sorted keys), for use after a hand edit.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	type Finding,
	type Row,
	readRegistry,
} from "../lib/rebuild-data";
import { isRetiredRow } from "../lib/rebuild-decisions";
import { mentions, stringLiterals } from "../lib/rebuild-literals";
import { UNIVERSE_SETS } from "./40-entry-universe";

/** The authored acceptance sets, one per Phase 5 area plus terminal identity. */
export const ACCEPTANCE_SETS = [
	"entry-sessions",
	"entry-workspace",
	"entry-shell-cli",
	"entry-privacy",
	"entry-identity",
	"entry-ide-flags",
];
export const EXEMPTION_SET = "entry-exemptions";
/** The only exemption category: the item states no runtime contract. */
export const EXEMPTION_CATEGORY = "no-contract";
/** Rows whose cited flags and words must occur in their reference test. */
export const LITERAL_PREFIX = "EIF-";

export interface EntryData {
	universe: Row[];
	acceptance: Row[];
	exemptions: Row[];
}

/** One citation: unknown, a live row citing a retired item, or covered by a live row. */
function citeProblem(
	item: string,
	live: boolean,
	known: Set<string>,
	retired: Set<string>,
): string | null {
	if (!known.has(item)) return `cites unknown item ${item}`;
	if (live && retired.has(item)) return `cites retired item ${item}`;
	return null;
}

function citationFindings(
	acceptance: Row[],
	known: Set<string>,
	retired: Set<string>,
): { findings: Finding[]; cited: Set<string> } {
	const findings: Finding[] = [];
	const cited = new Set<string>();
	for (const row of acceptance) {
		const where = String(row.id);
		const cites = row.cites;
		if (!Array.isArray(cites) || cites.length === 0) {
			findings.push({ where, problem: "cites no universe item" });
			continue;
		}
		// A retired row keeps its citations as history; it covers nothing.
		const live = !isRetiredRow(row);
		for (const item of cites.map(String)) {
			const problem = citeProblem(item, live, known, retired);
			if (problem) findings.push({ where, problem });
			else if (live) cited.add(item);
		}
	}
	return { findings, cited };
}

function exemptionFindings(
	exemptions: Row[],
	known: Set<string>,
	cited: Set<string>,
): { findings: Finding[]; exempt: Set<string> } {
	const findings: Finding[] = [];
	const exempt = new Set<string>();
	for (const row of exemptions) {
		const where = String(row.id);
		const item = String(row.item);
		if (row.id !== `EXM-${item}`) {
			findings.push({ where, problem: `id does not name its item ${item}` });
		}
		if (!known.has(item)) {
			findings.push({ where, problem: `exempts unknown item ${item}` });
		} else if (cited.has(item)) {
			findings.push({ where, problem: `exempts cited item ${item}` });
		}
		if (row.exemption !== EXEMPTION_CATEGORY) {
			findings.push({
				where,
				problem: `exemption category ${row.exemption} is not ${EXEMPTION_CATEGORY}`,
			});
		}
		if (typeof row.reason !== "string" || row.reason.trim().length < 20) {
			findings.push({ where, problem: "exemption without a reason" });
		}
		exempt.add(item);
	}
	return { findings, exempt };
}

/** Every way the matrix can fail to cover the universe. */
export function coverageFindings(data: EntryData): Finding[] {
	const findings: Finding[] = [];
	if (data.universe.length === 0) {
		findings.push({ where: "universe", problem: "no universe items" });
	}
	if (data.acceptance.length === 0) {
		findings.push({ where: "matrix", problem: "no acceptance rows" });
	}
	const known = new Set(data.universe.map((row) => String(row.id)));
	const retired = new Set(
		data.universe.filter(isRetiredRow).map((row) => String(row.id)),
	);
	const citations = citationFindings(data.acceptance, known, retired);
	const exemptions = exemptionFindings(
		data.exemptions.filter((row) => !isRetiredRow(row)),
		known,
		citations.cited,
	);
	findings.push(...citations.findings, ...exemptions.findings);
	for (const id of known) {
		if (retired.has(id)) continue;
		if (!citations.cited.has(id) && !exemptions.exempt.has(id)) {
			findings.push({
				where: id,
				problem: "uncovered item: no row cites it and no exemption names it",
			});
		}
	}
	return findings;
}

/** A cited reference must be a file in the checkout; evidence is never invented. */
export function evidenceFindings(root: string, acceptance: Row[]): Finding[] {
	return acceptance
		.filter((row) => !isRetiredRow(row))
		.filter((row) => row.reference_evidence !== null)
		.filter((row) => !existsSync(join(root, String(row.reference_evidence))))
		.map((row) => ({
			where: String(row.id),
			problem: `reference evidence ${row.reference_evidence} does not exist`,
		}));
}

function untestedFindings(row: Row): Finding[] {
	if (typeof row.notes === "string" && row.notes.trim().length >= 20) return [];
	return [
		{
			where: String(row.id),
			problem: "names no reference test and gives no reason in notes",
		},
	];
}

function literalFindings(
	row: Row,
	file: string,
	literals: string[],
	names: Map<string, string>,
): Finding[] {
	const where = String(row.id);
	if (!file.startsWith("tests/")) {
		return [
			{ where, problem: `reference evidence ${file} is not under tests/` },
		];
	}
	return (row.cites as unknown[])
		.map(String)
		.filter((item) => !mentions(literals, names.get(item) ?? item))
		.map((item) => ({
			where,
			problem: `cites ${item} but ${file} never names ${names.get(item) ?? item}`,
		}));
}

/**
 * An `EIF` row's reference test must pass or assert each cited flag or word
 * as a literal token; a row with no reference test must explain why.
 */
export function referenceLiteralFindings(
	root: string,
	data: EntryData,
): Finding[] {
	const names = new Map(
		data.universe.map((row) => [String(row.id), String(row.name)]),
	);
	const literalRows = data.acceptance.filter(
		(row) => String(row.id).startsWith(LITERAL_PREFIX) && !isRetiredRow(row),
	);
	return literalRows.flatMap((row) => {
		if (row.reference_evidence === null) return untestedFindings(row);
		const file = String(row.reference_evidence);
		const path = join(root, file);
		if (!existsSync(path)) return [];
		const literals = stringLiterals(readFileSync(path, "utf8"));
		return literalFindings(row, file, literals, names);
	});
}

/** Counts for the receipt line. */
export function coverageCounts(data: EntryData): Record<string, number> {
	const live = (rows: Row[]) => rows.filter((row) => !isRetiredRow(row));
	const universe = live(data.universe);
	const acceptance = live(data.acceptance);
	const exemptions = live(data.exemptions);
	const cited = new Set(
		acceptance.flatMap((row) => (row.cites as unknown[]).map(String)),
	);
	const exempt = new Set(
		exemptions
			.filter((row) => row.exemption === EXEMPTION_CATEGORY)
			.map((row) => String(row.item)),
	);
	const literalRows = acceptance.filter((row) =>
		String(row.id).startsWith(LITERAL_PREFIX),
	);
	const literalItems = (tested: boolean) =>
		literalRows
			.filter((row) => (row.reference_evidence !== null) === tested)
			.reduce((sum, row) => sum + (row.cites as unknown[]).length, 0);
	return {
		items: universe.length,
		retired_items: data.universe.length - universe.length,
		rows: acceptance.length,
		retired_rows: data.acceptance.length - acceptance.length,
		exemptions: exemptions.length,
		uncovered: universe.filter(
			(row) => !cited.has(String(row.id)) && !exempt.has(String(row.id)),
		).length,
		ide_flag_rows: literalRows.length,
		ide_flags_tested: literalItems(true),
		ide_flags_untested: literalItems(false),
	};
}

function readRows(root: string, file: string): Row[] {
	const path = join(root, "rebuild", file);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as Row);
}

function setFile(root: string, name: string): string {
	const spec = readRegistry(root).sets.find((set) => set.name === name);
	if (!spec) throw new Error(`set ${name} is not registered`);
	return spec.file;
}

/** The committed universe, matrix and exemptions of a checkout. */
export function readEntryData(root: string): EntryData {
	return {
		universe: UNIVERSE_SETS.flatMap((set) =>
			readRows(root, setFile(root, set.name)),
		),
		acceptance: ACCEPTANCE_SETS.flatMap((name) =>
			readRows(root, setFile(root, name)),
		),
		exemptions: readRows(root, setFile(root, EXEMPTION_SET)),
	};
}

function format(root: string): void {
	for (const name of [...ACCEPTANCE_SETS, EXEMPTION_SET]) {
		const file = setFile(root, name);
		writeFileSync(
			join(root, "rebuild", file),
			canonicalJsonl(readRows(root, file)),
		);
	}
}

function main(): void {
	const root = join(import.meta.dir, "../..");
	if (process.argv.includes("--format")) format(root);
	const data = readEntryData(root);
	const findings = [
		...coverageFindings(data),
		...evidenceFindings(root, data.acceptance),
		...referenceLiteralFindings(root, data),
	];
	for (const finding of findings) {
		console.error(`FAIL ${finding.where}: ${finding.problem}`);
	}
	const counts = Object.entries(coverageCounts(data))
		.map(([key, value]) => `${key}=${value}`)
		.join(" ");
	const receipt = `${counts} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|entry-coverage|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|entry-coverage|${receipt}`);
}

if (import.meta.main) main();
