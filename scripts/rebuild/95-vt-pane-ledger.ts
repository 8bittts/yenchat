// Write the VTP rows and the adapter coverage record of the direct VT pane
// (`_docs/16-rebuild.md` → Direct VT pane → Wiring ledger): one row per
// requirement sentence of the second and third Phase 4 checkboxes with its
// state, checks, negative controls and the run that would close a gap; one
// row per pane capability the throwaway pane did not make work, with the real
// pane's state; and the ADP operations the package provides.
// Fails when a sentence has no row or two, when a proven row has no check or a
// check that did not pass in rebuild/vt-pane/report.json, when a check is not
// a declared test or a known offline check, or when an identity answer
// differs from its EID row.
//
// Usage: bun scripts/rebuild/95-vt-pane-ledger.ts [--check]
// Prints RAN|vt-pane-ledger|requirements=<n> proven=<n> partial=<n> pan=<n> adp_provided=<n> adp_partial=<n> findings=0 stale=0.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, type Row } from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import {
	ADAPTER_COVERAGE,
	CHECKBOXES,
	coverageFindings,
	type Finding,
	IDENTITY_SOURCE,
	identityFindings,
	PAN_STATES,
	REQUIREMENTS,
	requirementFindings,
	requirementSentences,
	TODOS_FILE,
	unexecutedFindings,
	VTP_ROWS,
} from "./lib/vt-pane-ledger";
import {
	COVERAGE_FILE,
	declaredTests,
	PACKAGE_DIR,
	REPORT_FILE,
	readSources,
} from "./lib/vt-pane-run";

/** Offline checks in tests/217 that a row may cite. */
export const TS_CHECKS = [
	"ts:effectFindings",
	"ts:identityFindings",
	"ts:ownParserFindings",
	"ts:sanitizerRun",
	"ts:uncheckedResultFindings",
];

interface RunReport {
	passed_tests: string[];
	runs: { label: string; exit: number | null; sanitizer_reports: number }[];
}

export interface LedgerInputs {
	todos: string;
	declared: string[];
	report: RunReport | null;
	panRows: { id: string; state: string }[];
	adpIds: string[];
	packageSource: string;
	identitySource: string;
	eid: Record<string, string>;
}

function readJsonl<T>(root: string, path: string): T[] {
	return readFileSync(join(root, path), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as T);
}

export function readLedgerInputs(root: string = REPO_ROOT): LedgerInputs {
	const reportPath = join(root, REPORT_FILE);
	const eidRows = readJsonl<{ id: string; expected: string }>(
		root,
		"rebuild/rows/entry-identity.jsonl",
	);
	return {
		todos: readFileSync(join(root, TODOS_FILE), "utf8"),
		declared: declaredTests(readSources(root, `${PACKAGE_DIR}/Tests`)),
		report: existsSync(reportPath)
			? (JSON.parse(readFileSync(reportPath, "utf8")) as RunReport)
			: null,
		panRows: readJsonl(root, "rebuild/rows/pane-capabilities.jsonl"),
		adpIds: readJsonl<{ id: string }>(
			root,
			"rebuild/rows/adapter-operations.jsonl",
		).map((r) => r.id),
		packageSource: Object.values(
			readSources(root, `${PACKAGE_DIR}/Sources`),
		).join("\n"),
		identitySource: readFileSync(join(root, IDENTITY_SOURCE), "utf8"),
		eid: Object.fromEntries(eidRows.map((r) => [r.id, r.expected])),
	};
}

/** The sanitizer run passed clean and its negative control reported a race. */
export function sanitizerFindings(report: RunReport | null): Finding[] {
	const tsan = report?.runs.find((r) => r.label === "tsan");
	const neg = report?.runs.find((r) => r.label === "tsan-negative-control");
	const findings: Finding[] = [];
	const clean = tsan?.exit === 0 && tsan.sanitizer_reports === 0;
	if (!clean)
		findings.push({ where: "tsan", problem: "no clean sanitizer run" });
	if (!neg || neg.exit === 0 || neg.sanitizer_reports === 0)
		findings.push({
			where: "tsan-negative-control",
			problem: "the negative control did not report a race",
		});
	return findings;
}

function panFindings(inputs: LedgerInputs, known: Set<string>): Finding[] {
	const notWorking = inputs.panRows
		.filter((r) => r.state !== "works")
		.map((r) => r.id);
	const findings: Finding[] = notWorking
		.filter((id) => !PAN_STATES.some((p) => p.pan === id))
		.map((id) => ({ where: id, problem: "no real-pane state" }));
	for (const p of PAN_STATES) {
		if (!notWorking.includes(p.pan))
			findings.push({ where: p.pan, problem: "not a PAN row that fails" });
		if (p.state === "works" && p.checks.length === 0)
			findings.push({ where: p.pan, problem: "works without a check" });
		for (const c of p.checks.filter((c) => !known.has(c)))
			findings.push({ where: p.pan, problem: `unknown check ${c}` });
	}
	return findings;
}

function adapterFindings(inputs: LedgerInputs): Finding[] {
	const findings: Finding[] = [];
	for (const a of ADAPTER_COVERAGE) {
		if (!inputs.adpIds.includes(a.adp))
			findings.push({ where: a.adp, problem: "not an ADP row" });
		for (const s of a.symbols) {
			const re = new RegExp(
				`public (final )?(func|var|let|class|struct|enum|protocol) ${s}\\b`,
			);
			if (!re.test(inputs.packageSource))
				findings.push({ where: a.adp, problem: `no public ${s} in yen-vt` });
		}
	}
	return findings;
}

export function ledgerFindings(inputs: LedgerInputs): Finding[] {
	const known = new Set([...inputs.declared, ...TS_CHECKS]);
	const sentences = CHECKBOXES.flatMap((c) =>
		requirementSentences(inputs.todos, c),
	);
	const findings = coverageFindings(sentences, REQUIREMENTS);
	if (sentences.length === 0)
		findings.push({ where: TODOS_FILE, problem: "no requirement sentences" });
	for (const r of REQUIREMENTS) findings.push(...requirementFindings(r, known));
	findings.push(
		...unexecutedFindings(REQUIREMENTS, inputs.report?.passed_tests ?? null),
		...sanitizerFindings(inputs.report),
		...identityFindings(inputs.identitySource, inputs.eid),
		...panFindings(inputs, known),
		...adapterFindings(inputs),
	);
	return findings;
}

function evidence(checks: string[], passed: string[]): string {
	const swift = checks.filter((c) => !c.startsWith("ts:"));
	if (checks.length === 0) return "unverified";
	return swift.every((c) => passed.includes(c))
		? "executed"
		: "source-inspected";
}

export function ledgerRows(inputs: LedgerInputs): Row[] {
	const passed = inputs.report?.passed_tests ?? [];
	const counters = new Map<string, number>();
	const requirementRows = REQUIREMENTS.map((r) => {
		const n = (counters.get(r.group) ?? 0) + 1;
		counters.set(r.group, n);
		return {
			checkbox: requirementSentences(
				inputs.todos,
				CHECKBOXES[0] as string,
			).includes(r.sentence)
				? "build"
				: "wire",
			checks: r.checks,
			evidence: evidence(r.checks, passed),
			gap: r.gap || null,
			group: r.group,
			id: `VTP-${r.group}-${n}`,
			negative_controls: r.negative_controls,
			owner: "_docs/16-rebuild.md",
			pan: null,
			proving_run: r.proving_run || null,
			sentence: r.sentence,
			state: r.state,
			subject: "requirement",
		};
	});
	const panRows = PAN_STATES.map((p) => ({
		checkbox: null,
		checks: p.checks,
		evidence: evidence(p.checks, passed),
		gap: p.note,
		group: "pan",
		id: `VTP-pan-${p.pan.replace(/^PAN-/, "")}`,
		negative_controls: [],
		owner: "_docs/16-rebuild.md",
		pan: p.pan,
		proving_run: null,
		sentence: null,
		state: p.state,
		subject: "pan-capability",
	}));
	return [...requirementRows, ...panRows] as Row[];
}

export function coverageRecord(inputs: LedgerInputs): string {
	const provided = new Map(ADAPTER_COVERAGE.map((a) => [a.adp, a]));
	return canonicalJson({
		note: "ADP operations the yen-vt package provides; every other operation is the tracked host's or not yet built.",
		operations: inputs.adpIds.map((id) => ({
			coverage: provided.get(id)?.coverage ?? "not-provided",
			id,
			note: provided.get(id)?.note || null,
			symbols: provided.get(id)?.symbols ?? [],
		})),
	});
}

function main(): void {
	const check = process.argv.includes("--check");
	const inputs = readLedgerInputs();
	const findings = ledgerFindings(inputs);
	for (const f of findings) console.error(`FAIL ${f.where}: ${f.problem}`);
	const rows = ledgerRows(inputs);
	const stale =
		findings.length > 0
			? 0
			: writeOrCheck(
					REPO_ROOT,
					[
						[VTP_ROWS, canonicalJsonl(rows)],
						[COVERAGE_FILE, coverageRecord(inputs)],
					],
					check,
				);
	const req = rows.filter((r) => r.subject === "requirement");
	const count = (s: string) => req.filter((r) => r.state === s).length;
	const cov = (c: string) =>
		ADAPTER_COVERAGE.filter((a) => a.coverage === c).length;
	const receipt = `requirements=${req.length} proven=${count("proven")} partial=${count("partial")} pan=${rows.length - req.length} adp_provided=${cov("provided")} adp_partial=${cov("partial")} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|vt-pane-ledger|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|vt-pane-ledger|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
