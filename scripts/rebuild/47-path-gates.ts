// Write the path-dependent gate rows (`_docs/16-rebuild.md` → Build
// responsibilities): one `PDG` row per gate predicate on the generated tree
// (from the `GTP` rows), on an overlay source path the tracked host takes over,
// or on a path a scanner cannot resolve (authored), plus one `reader` row per
// file that reads an overlay source path without a predicate. Each predicate
// row says what the gate does when the path is absent, the negative test that
// guards it today and what must change when the input moves. Every shell
// predicate that can run alone runs against a scratch copy with its path
// present and removed; one that answers the same both times fails the run.
//
// Usage: bun scripts/rebuild/47-path-gates.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { absentBranch, branchFinding } from "./lib/duty-branch";
import { EXTRA_SITES, OVERLAY_RULES } from "./lib/duty-gate-rules";
import {
	effectOf,
	fromExtraSites,
	fromGtp,
	fromOverlaySites,
	type GtpSiteFacts,
	guardFinding,
	negativeTest,
	onMove,
	type PdgInput,
	targetOf,
	testBlocks,
} from "./lib/duty-gates";
import { type Negative, negatives } from "./lib/duty-negative";
import { NEGATIVE_RULES, type NegativeRule } from "./lib/duty-negative-rules";
import { type Proof, runProofs } from "./lib/duty-proof";
import {
	OVERLAY_SOURCE,
	type OverlaySite,
	overlaySites,
} from "./lib/duty-scan";
import { readRows } from "./lib/duty-source";
import { findSites, gateFiles, normalize } from "./lib/gate-predicates";
import { git, REPO_ROOT } from "./lib/host";

export const PDG_FILE = "rebuild/rows/path-gates.jsonl";
export const PDG_RECORD = "rebuild/duties/path-gates.json";
const OWNER = "_docs/16-rebuild.md";

function reader(root: string): (file: string) => string | null {
	const tracked = new Set(git(["ls-files"], root).split("\n").filter(Boolean));
	return (file) =>
		tracked.has(file) ? readFileSync(join(root, file), "utf8") : null;
}

/** Resolved paths of each GTP row's site, joined by file, predicate text and order. */
function gtpFacts(root: string, gtp: Row[]): Map<string, GtpSiteFacts> {
	const byText = new Map<string, { paths: string[]; ref: string }[]>();
	for (const site of findSites(root)) {
		const k = `${site.file}|${normalize(site.text)}`;
		byText.set(k, [
			...(byText.get(k) ?? []),
			{ paths: site.paths ?? [], ref: site.tree_ref },
		]);
	}
	const out = new Map<string, GtpSiteFacts>();
	const used = new Map<string, number>();
	for (const row of [...gtp].sort((a, b) => Number(a.line) - Number(b.line))) {
		const k = `${row.file}|${normalize(String(row.predicate))}`;
		const n = used.get(k) ?? 0;
		used.set(k, n + 1);
		const facts = byText.get(k)?.[n];
		if (facts) out.set(String(row.id), facts);
	}
	return out;
}

/** The overlay path a site tests: the literal on the line or in the variable's assignment. */
function overlayPath(site: OverlaySite, text: string | null): string {
	const literal = (s: string): string | null => {
		const m = /overlays\/macos([^"'\s]*)/.exec(s);
		return m ? `${OVERLAY_SOURCE}${m[1]}` : null;
	};
	const onLine = literal(site.text);
	if (onLine) return onLine;
	const assign = (text ?? "")
		.split("\n")
		.find((l) => new RegExp(`^\\s*(?:local\\s+)?${site.ref}=`).test(l));
	return (assign && literal(assign)) ?? site.ref;
}

function readerRows(root: string, predicateFiles: Set<string>): Row[] {
	const files = gateFiles(root).filter(
		(f) => !f.startsWith("scripts/rebuild/"),
	);
	const out: Row[] = [];
	for (const file of files) {
		const lines = readFileSync(join(root, file), "utf8").split("\n");
		const hits = lines.flatMap((l, i) =>
			/overlays\/macos(?![\w.-])/.test(l) ? [i + 1] : [],
		);
		if (hits.length === 0) continue;
		out.push({
			absent_effect: "unverified",
			behavior: "reads",
			depends_on_tracked_host: true,
			evidence: "source-inspected",
			file,
			finding: null,
			guard: null,
			id: `PDG-reader-${file.replace(/\.[a-z]+$/, "").replace(/[^A-Za-z0-9]+/g, "-")}`,
			kind: "reader",
			line: hits[0] as number,
			needs_negative_test: false,
			negative_run: null,
			negative_test: null,
			negative_test_basis: null,
			no_test_reason: null,
			on_move: onMove("overlay-source", file),
			owner: OWNER,
			path: OVERLAY_SOURCE,
			predicate: null,
			proof: null,
			reason: `Names an overlay source path on ${hits.length} lines${predicateFiles.has(file) ? ", besides its predicate rows" : ""}; what it does when the file is gone is not checked here.`,
			source: "overlay-scan",
			target: "overlay-source",
		});
	}
	return out;
}

/**
 * Fatal findings for the executed proofs: a predicate that answers the same
 * with its path present and removed, and a `fails` row whose branch for the
 * removed path holds no failure.
 */
export function proofFindings(
	inputs: PdgInput[],
	proofs: Map<string, Proof>,
	read: (file: string) => string | null,
): string[] {
	const out: string[] = [];
	for (const input of inputs) {
		const p = proofs.get(input.key);
		if (!p) continue;
		if (p.present === p.absent) {
			out.push(
				`${input.key}|proof|the predicate answers ${p.present} with its path present and removed`,
			);
			continue;
		}
		if (effectOf(input.behavior) !== "fails") continue;
		const lines = (read(input.file) ?? "").split("\n");
		const f = branchFinding(
			absentBranch(lines, input.line - 1, input.predicate, p.absent),
		);
		if (f) out.push(`${input.key}|branch|${f}`);
	}
	return out;
}

function rowFinding(effect: string, input: PdgInput): string | null {
	if (effect !== "passes") return null;
	return input.behavior === "reports"
		? "Passes in the default report mode when its input is absent; only an enforce run fails."
		: "Passes when its input is absent and no other check fails in its place.";
}

function moves(input: PdgInput): boolean {
	return !onMove(
		targetOf(input.paths[0] ?? input.path, input.ref),
		input.file,
	).startsWith("Nothing");
}

function predicateRow(
	input: PdgInput,
	proof: Proof | undefined,
	negative: Negative,
): Row {
	const target = targetOf(input.paths[0] ?? input.path, input.ref);
	const effect = effectOf(input.behavior);
	const move = onMove(target, input.file);
	return {
		absent_effect: effect,
		behavior: input.behavior,
		depends_on_tracked_host: ["overlay-source", "product", "project"].includes(
			target,
		),
		evidence: proof ? "executed" : "source-inspected",
		file: input.file,
		finding: rowFinding(effect, input),
		guard: input.guard,
		id: `PDG-${input.key}`,
		kind: "predicate",
		line: input.line,
		needs_negative_test:
			moves(input) &&
			negative.negative_test === null &&
			negative.no_test_reason === null,
		negative_run: negative.negative_run,
		negative_test: negative.negative_test,
		negative_test_basis: negative.negative_test_basis,
		no_test_reason: negative.no_test_reason,
		on_move: move,
		owner: OWNER,
		path: input.paths[0] ?? input.path,
		predicate: input.predicate,
		proof: proof ?? null,
		reason: input.reason,
		source: input.source,
		target,
	};
}

const PASSES_OR_SKIPS = [
	"passes",
	"passes-guarded",
	"skips",
	"absence-required",
	"not-a-gate",
];

function tally(rows: Row[], key: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const r of rows)
		if (r[key] !== null) out[String(r[key])] = (out[String(r[key])] ?? 0) + 1;
	return out;
}

function summarize(
	rows: Row[],
	gtpRows: number,
	proven: number,
): Record<string, unknown> {
	const count = (f: (r: Row) => boolean): number => rows.filter(f).length;
	return {
		by_effect: tally(rows, "absent_effect"),
		by_negative_basis: tally(rows, "negative_test_basis"),
		by_target: tally(rows, "target"),
		findings: count((r) => r.finding !== null),
		gtp_rows: gtpRows,
		gtp_rows_listed: count((r) => String(r.source).startsWith("GTP-")),
		moving_gates: count(
			(r) => r.kind === "predicate" && !String(r.on_move).startsWith("Nothing"),
		),
		needs_negative_test: count((r) => r.needs_negative_test === true),
		proven,
		proven_passes_or_skips: count(
			(r) =>
				r.proof !== null && PASSES_OR_SKIPS.includes(String(r.absent_effect)),
		),
		rows: rows.length,
		unproven_passes_or_skips: count(
			(r) =>
				r.proof === null &&
				r.kind === "predicate" &&
				PASSES_OR_SKIPS.includes(String(r.absent_effect)),
		),
		with_negative_test: count((r) => r.negative_test !== null),
	};
}

export function build(
	root: string,
	rules: NegativeRule[] = NEGATIVE_RULES,
): {
	rows: Row[];
	fatal: string[];
	summary: Record<string, unknown>;
} {
	const fatal: string[] = [];
	const read = reader(root);
	const gtp = readRows(root, "gate-predicates.jsonl");
	const facts = gtpFacts(root, gtp);
	const gtpLines = new Set(
		gtp.map((r) => `${r.file}|${normalize(String(r.predicate))}`),
	);
	const inputs: PdgInput[] = [
		...gtp.flatMap((r) => {
			const i = fromGtp(r, facts.get(String(r.id)));
			return i ? [i] : [];
		}),
		...fromOverlaySites(
			overlaySites(root).filter((s) => !gtpLines.has(`${s.file}|${s.text}`)),
			OVERLAY_RULES,
			(s) => overlayPath(s, read(s.file)),
			fatal,
		),
		...fromExtraSites(EXTRA_SITES, read, fatal),
	];
	for (const input of inputs) {
		const g = guardFinding(input, read);
		if (g) fatal.push(g);
	}
	const proofs = runProofs(
		inputs
			.filter((i) => i.file.endsWith(".sh") && i.paths.length === 1)
			.map((i) => ({
				key: i.key,
				predicate: i.predicate,
				path: i.paths[0] as string,
			})),
	);
	fatal.push(...proofFindings(inputs, proofs, read));
	const testFiles = git(["ls-files", "tests/"], root)
		.split("\n")
		.filter((f) => /\.(test|policy|prod)\.tsx?$/.test(f));
	const texts = new Map(
		testFiles.map((f) => [f, readFileSync(join(root, f), "utf8")]),
	);
	const blocks = [...texts].flatMap(([f, t]) => testBlocks(f, t));
	const negs = negatives(
		inputs.map((i) => ({
			key: i.key,
			file: i.file,
			line: i.line,
			predicate: i.predicate,
			behavior: i.behavior,
			guard: i.guard,
			moving: moves(i),
			nameMatch: negativeTest(
				i.file,
				i.paths[0] ?? i.path,
				i.ref,
				blocks,
				texts,
			),
		})),
		{ read, blocks, texts, rules },
		fatal,
	);
	const rows = inputs.map((i) =>
		predicateRow(i, proofs.get(i.key), negs.get(i.key) as Negative),
	);
	rows.push(
		...readerRows(
			root,
			new Set(inputs.filter((i) => i.source !== "authored").map((i) => i.file)),
		),
	);
	for (const r of rows)
		if (r.needs_negative_test === true)
			fatal.push(
				`${r.id}|negative|the gate moves with its input and has no negative test and no recorded reason`,
			);
	const ids = rows.map((r) => String(r.id));
	for (const id of ids)
		if (ids.indexOf(id) !== ids.lastIndexOf(id)) fatal.push(`${id}|duplicate`);
	return { rows, fatal, summary: summarize(rows, gtp.length, proofs.size) };
}

function main(): void {
	const { rows, fatal, summary } = build(REPO_ROOT);
	for (const f of fatal) console.log(`FAIL|${f}`);
	if (fatal.length > 0) process.exit(1);
	const set = canonicalJsonl(rows);
	const files: [string, string][] = [
		[PDG_FILE, set],
		[
			PDG_RECORD,
			canonicalJson({
				...summary,
				evidence: "executed",
				set_sha256: sha256(set),
			}),
		],
	];
	if (process.argv.includes("--check")) {
		const stale = files.filter(
			([p, t]) =>
				!existsSync(join(REPO_ROOT, p)) ||
				readFileSync(join(REPO_ROOT, p), "utf8") !== t,
		);
		for (const [p] of stale) console.log(`FAIL|${p}|stale`);
		console.log(
			`${stale.length === 0 ? "RAN" : "FAIL"}|path-gates|check rows=${summary.rows} stale=${stale.length}`,
		);
		process.exit(stale.length === 0 ? 0 : 1);
	}
	for (const [p, t] of files) writeChecked(p, t);
	console.log(
		`RAN|path-gates|rows=${summary.rows} proven=${summary.proven} findings=${summary.findings} moving=${summary.moving_gates} needs_negative_test=${summary.needs_negative_test} negative=${Object.entries(
			summary.by_negative_basis as Record<string, number>,
		)
			.map(([k, v]) => `${k}:${v}`)
			.join(",")}`,
	);
}

if (import.meta.main) main();
