// Judge signed-app matrix rows against rebuild/captures/candidate-runtime.json.
//
//   bun scripts/rebuild/13-runtime-capture-rows.ts --check
//   bun scripts/rebuild/13-runtime-capture-rows.ts --apply
//
// --check fails when a judged row is still pending but the capture satisfies it,
// or when a judged row is pass/fail and the capture no longer satisfies it.
// --apply marks pending rows pass when the capture satisfies them.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	type Row,
	readRegistry,
	validateRebuildData,
} from "../lib/rebuild-data";
import { REPO_ROOT } from "./lib/host";
import {
	RUNTIME_CAPTURE_JUDGES,
	RUNTIME_CAPTURE_ROW_SETS,
	type RuntimeCapture,
	runtimeCaptureFindings,
} from "./lib/runtime-capture-judges";

const CAPTURE_PATH = "rebuild/captures/candidate-runtime.json";
const CANDIDATE_EVIDENCE = CAPTURE_PATH;
const PROVISIONAL_NOTE =
	"Provisional: the capture ran with persistent sessions off (rebuild/captures/candidate-runtime.json → fixture.persistent_sessions); repeat with sessions on before freezing.";

function loadCapture(root: string): RuntimeCapture {
	const text = readFileSync(join(root, CAPTURE_PATH), "utf8");
	return JSON.parse(text) as RuntimeCapture;
}

function judgeResults(capture: RuntimeCapture): Map<string, string[]> {
	return new Map(
		runtimeCaptureFindings(capture).map(({ id, findings }) => [id, findings]),
	);
}

function checkOneRow(
	id: string,
	findings: string[],
	sets: Map<string, Row[]>,
): string[] {
	const setName = RUNTIME_CAPTURE_ROW_SETS[id];
	if (!setName) return [`${id}: not listed in RUNTIME_CAPTURE_ROW_SETS`];
	const row = sets.get(setName)?.find((r) => r.id === id);
	if (!row) return [`${id}: missing from ${setName}`];
	if (row.check !== "signed-app")
		return [`${id}: check is ${String(row.check)}, not signed-app`];
	const out: string[] = [];
	const ok = findings.length === 0;
	if (row.status === "pending" && ok)
		out.push(`${id}: pending but the capture passes (run --apply)`);
	if ((row.status === "pass" || row.status === "fail") && !ok) {
		out.push(`${id}: ${row.status} but capture fails: ${findings.join("; ")}`);
	}
	if (row.status === "pass" && row.candidate_evidence !== CANDIDATE_EVIDENCE) {
		out.push(
			`${id}: pass cites ${String(row.candidate_evidence)}, not ${CANDIDATE_EVIDENCE}`,
		);
	}
	return out;
}

function check(
	sets: Map<string, Row[]>,
	judged: Map<string, string[]>,
): string[] {
	return [...judged].flatMap(([id, findings]) =>
		checkOneRow(id, findings, sets),
	);
}

function passRow(row: Row): Row {
	const notes = row.notes
		? `${String(row.notes)} ${PROVISIONAL_NOTE}`
		: PROVISIONAL_NOTE;
	return {
		...row,
		status: "pass",
		evidence: "executed",
		candidate_evidence: CANDIDATE_EVIDENCE,
		reference_evidence:
			row.reference_evidence ?? "rebuild/captures/reference-runtime.json",
		notes,
	};
}

function markPendingPass(
	id: string,
	sets: Map<string, Row[]>,
	dirty: Set<string>,
): boolean {
	const setName = RUNTIME_CAPTURE_ROW_SETS[id];
	if (!setName) return false;
	const rows = sets.get(setName);
	const index = rows?.findIndex((r) => r.id === id) ?? -1;
	if (!rows || index < 0) return false;
	const row = rows[index] as Row;
	if (row.status !== "pending") return false;
	rows[index] = passRow(row);
	dirty.add(setName);
	return true;
}

function writeDirtySets(sets: Map<string, Row[]>, dirty: Set<string>): void {
	for (const spec of readRegistry(REPO_ROOT).sets) {
		if (!dirty.has(spec.name)) continue;
		const rows = sets.get(spec.name);
		if (!rows) continue;
		writeFileSync(join(REPO_ROOT, "rebuild", spec.file), canonicalJsonl(rows));
	}
}

function apply(
	sets: Map<string, Row[]>,
	judged: Map<string, string[]>,
): number {
	let updated = 0;
	const dirty = new Set<string>();
	for (const [id, findings] of judged) {
		if (findings.length > 0) continue;
		if (markPendingPass(id, sets, dirty)) updated++;
	}
	writeDirtySets(sets, dirty);
	return updated;
}

function main(): void {
	const capture = loadCapture(REPO_ROOT);
	const judged = judgeResults(capture);
	const { sets, findings } = validateRebuildData(REPO_ROOT);
	if (findings.length > 0) {
		for (const f of findings)
			console.error(`FAIL|runtime-capture-rows|${f.where}: ${f.problem}`);
		process.exit(1);
	}
	const problems = check(sets, judged);
	if (process.argv.includes("--apply")) {
		const n = apply(sets, judged);
		const after = validateRebuildData(REPO_ROOT);
		if (after.findings.length > 0) {
			for (const f of after.findings)
				console.error(`FAIL|runtime-capture-rows|${f.where}: ${f.problem}`);
			process.exit(1);
		}
		console.log(
			`RAN|runtime-capture-rows|apply updated=${n} judged=${Object.keys(RUNTIME_CAPTURE_JUDGES).length}`,
		);
		return;
	}
	for (const p of problems) console.error(`FAIL|runtime-capture-rows|${p}`);
	const failing = problems.length > 0;
	console.log(
		`${failing ? "FAIL" : "RAN"}|runtime-capture-rows|judged=${Object.keys(RUNTIME_CAPTURE_JUDGES).length} findings=${problems.length}`,
	);
	if (failing) process.exit(1);
}

if (import.meta.main) main();
