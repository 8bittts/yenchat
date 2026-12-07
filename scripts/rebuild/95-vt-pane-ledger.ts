// Write the VTP rows and the adapter coverage record of the direct VT pane
// (`_docs/16-rebuild.md` → Direct VT pane → Wiring ledger): one row per
// requirement sentence of the second and third Phase 4 checkboxes with its
// state, checks, negative controls and the run that would close a gap; one
// row per pane capability the throwaway pane did not make work, with the real
// pane's state; and the ADP operations the package provides.
// Fails when a sentence has no row or two, when a proven row has no check or a
// check that did not pass in rebuild/vt-pane/report.json, when a check is not
// a declared test or a known offline check, when the run record is for
// other package sources or lacks a strict-libdispatch or sanitizer run with
// its negative control, or when an identity answer differs from its EID row.
//
// Usage: bun scripts/rebuild/95-vt-pane-ledger.ts [--check]
// Prints RAN|vt-pane-ledger|requirements=<n> proven=<n> partial=<n> pan=<n> adp_provided=<n> adp_partial=<n> findings=0 stale=0.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import {
	ADAPTER_COVERAGE,
	CHECKBOXES,
	controlFindings,
	coverageFindings,
	type Finding,
	IDENTITY_SOURCE,
	identityFindings,
	PAN_STATES,
	panUnexecutedFindings,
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
	GATED_TESTS,
	MEMORY_BUDGET_ROW,
	MEMORY_WORKLOADS,
	type MemoryRecord,
	PACKAGE_DIR,
	REPORT_FILE,
	readInputs,
	readSources,
	STRICT_CONTROL,
	TSAN_CONTROL,
} from "./lib/vt-pane-run";

/** Offline checks in tests/217 that a row may cite. */
export const TS_CHECKS = [
	"ts:effectFindings",
	"ts:identityFindings",
	"ts:ownParserFindings",
	"ts:sanitizerRun",
	"ts:strictRuns",
	"ts:uncheckedResultFindings",
];

interface RunReport {
	passed_tests: string[];
	artifact?: { xcframework_sha256?: string };
	package_sources_sha256?: string;
	runs: {
		label: string;
		exit: number | null;
		sanitizer_reports: number;
		libdispatch_strict?: boolean;
	}[];
	negative_controls?: { label: string; observed: boolean; test?: string }[];
	memory?: MemoryRecord;
}

export interface LedgerInputs {
	todos: string;
	declared: string[];
	report: RunReport | null;
	/** The digest of the package sources as 93-vt-pane-run.ts records it. */
	sourcesDigest: string;
	/** The library archive digest `yen-vt/vt-inputs.json` pins. */
	pinnedArchive: string;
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
		sourcesDigest: sourcesDigest(root),
		pinnedArchive: readInputs(root).xcframework.sha256,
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

/** The digest 93-vt-pane-run.ts writes as `package_sources_sha256`. */
export function sourcesDigest(root: string = REPO_ROOT): string {
	return sha256(canonicalJson(readSources(root, PACKAGE_DIR)));
}

function controlObserved(report: RunReport | null, label: string): boolean {
	return (
		report?.negative_controls?.find((c) => c.label === label)?.observed === true
	);
}

/** The sanitizer run passed clean and its negative control reported a race. */
export function sanitizerFindings(report: RunReport | null): Finding[] {
	const tsan = report?.runs.find((r) => r.label === "tsan");
	const findings: Finding[] = [];
	const clean = tsan?.exit === 0 && tsan.sanitizer_reports === 0;
	if (!clean)
		findings.push({ where: "tsan", problem: "no clean sanitizer run" });
	if (!controlObserved(report, TSAN_CONTROL))
		findings.push({
			where: TSAN_CONTROL,
			problem: "the negative control did not report a race",
		});
	return findings;
}

/**
 * Every plain run passed with libdispatch in strict mode, where a pty closed
 * under a live dispatch source traps, and the negative control trapped.
 */
export function strictFindings(report: RunReport | null): Finding[] {
	const plain = report?.runs.filter((r) => r.label.startsWith("run-")) ?? [];
	const findings: Finding[] = [];
	if (
		plain.length === 0 ||
		plain.some((r) => r.exit !== 0 || r.libdispatch_strict !== true)
	)
		findings.push({
			where: "plain runs",
			problem: "no clean run with strict libdispatch",
		});
	if (!controlObserved(report, STRICT_CONTROL))
		findings.push({
			where: STRICT_CONTROL,
			problem: "the negative control did not trap",
		});
	return findings;
}

/**
 * The memory record holds every workload with a positive resident byte count
 * from each plain run, names its budget row, and says whether the two can be
 * compared and why.
 */
export function memoryFindings(report: RunReport | null): Finding[] {
	const memory = report?.memory;
	if (!memory) return [{ where: "memory", problem: "no memory record" }];
	const findings: Finding[] = [];
	const runs =
		report?.runs.filter((r) => r.label.startsWith("run-")).length ?? 0;
	if (memory.budget_row !== MEMORY_BUDGET_ROW)
		findings.push({
			where: "memory",
			problem: "not beside the memory budget row",
		});
	if (typeof memory.comparable !== "boolean" || !memory.reason)
		findings.push({
			where: "memory",
			problem: "no comparability verdict and reason",
		});
	const names = memory.workloads.map((w) => w.workload);
	if (names.join(",") !== MEMORY_WORKLOADS.join(","))
		findings.push({ where: "memory", problem: `workloads ${names.join(",")}` });
	for (const w of memory.workloads) {
		if (
			runs === 0 ||
			w.resident_bytes.length !== runs ||
			w.resident_bytes.some((b) => !(b > 0))
		)
			findings.push({
				where: `memory ${w.workload}`,
				problem: "not one positive resident byte count per plain run",
			});
	}
	return findings;
}

export const ARCHIVE_PROBLEM =
	"the run record was made with another library archive than yen-vt/vt-inputs.json pins; run 93-vt-pane-run.ts again";

/** The run record was made with the library archive the package pins. */
export function archiveFindings(
	report: RunReport | null,
	pinned: string,
): Finding[] {
	// The sources digest covers the Swift, C and header files only, so the pin needs its own rule.
	const made = report?.artifact?.xcframework_sha256;
	return /^[0-9a-f]{64}$/.test(pinned) && made === pinned
		? []
		: [{ where: REPORT_FILE, problem: ARCHIVE_PROBLEM }];
}

/** The run record is for the package sources as they are now. */
export function freshnessFindings(
	report: RunReport | null,
	digest: string,
): Finding[] {
	return report?.package_sources_sha256 === digest
		? []
		: [
				{
					where: REPORT_FILE,
					problem:
						"the run record is for other package sources; run 93-vt-pane-run.ts again",
				},
			];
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
		...panUnexecutedFindings(PAN_STATES, inputs.report?.passed_tests ?? null),
		...controlFindings(
			REQUIREMENTS,
			inputs.report?.passed_tests ?? null,
			inputs.report?.negative_controls ?? [],
			GATED_TESTS,
		),
		...memoryFindings(inputs.report),
		...freshnessFindings(inputs.report, inputs.sourcesDigest),
		...archiveFindings(inputs.report, inputs.pinnedArchive),
		...sanitizerFindings(inputs.report),
		...strictFindings(inputs.report),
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
