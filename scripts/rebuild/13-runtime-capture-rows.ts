// Judge signed-app matrix rows against the committed runtime captures.
//
//   bun scripts/rebuild/13-runtime-capture-rows.ts --check
//   bun scripts/rebuild/13-runtime-capture-rows.ts --apply
//
// --check fails when a judged row is still pending but the capture satisfies it,
// or when a judged row is pass/fail and the capture no longer satisfies it.
// --apply marks pending rows pass when the capture satisfies them.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	type Row,
	readRegistry,
	validateRebuildData,
} from "../lib/rebuild-data";
import { REPO_ROOT } from "./lib/host";
import {
	PROVISIONAL_NOTE_BASH,
	PROVISIONAL_NOTE_OFF,
	PROVISIONAL_NOTE_ON,
	RUNTIME_CAPTURE_APPLY_SLICE_NOTES,
	RUNTIME_CAPTURE_EVIDENCE,
	RUNTIME_CAPTURE_JUDGES,
	RUNTIME_CAPTURE_ROW_SETS,
	type RuntimeCapture,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "./lib/runtime-capture-judges";

const CAPTURE_FILES = [
	"rebuild/captures/candidate-runtime.json",
	"rebuild/captures/candidate-runtime-sessions-on.json",
	"rebuild/captures/candidate-runtime-bash.json",
] as const;

function loadCapture(root: string, path: string): RuntimeCapture {
	const text = readFileSync(join(root, path), "utf8");
	return JSON.parse(text) as RuntimeCapture;
}

interface JudgedRow {
	id: string;
	findings: string[];
	evidencePath: string;
}

function allJudged(root: string): JudgedRow[] {
	const out: JudgedRow[] = [];
	for (const path of CAPTURE_FILES) {
		if (!existsSync(join(root, path))) continue;
		const judgeIds = runtimeCaptureJudgeIdsForFile(path);
		if (judgeIds.length === 0) continue;
		const capture = loadCapture(root, path);
		for (const { id, findings } of runtimeCaptureFindings(capture, judgeIds)) {
			out.push({ id, findings, evidencePath: path });
		}
	}
	return out;
}

function checkOneRow(judged: JudgedRow, sets: Map<string, Row[]>): string[] {
	const { id, findings, evidencePath } = judged;
	const setName = RUNTIME_CAPTURE_ROW_SETS[id];
	if (!setName) return [`${id}: not listed in RUNTIME_CAPTURE_ROW_SETS`];
	const row = sets.get(setName)?.find((r) => r.id === id);
	if (!row) return [`${id}: missing from ${setName}`];
	if (row.check !== "signed-app")
		return [`${id}: check is ${String(row.check)}, not signed-app`];
	const expectedPath = RUNTIME_CAPTURE_EVIDENCE[id];
	if (expectedPath !== evidencePath) {
		return [`${id}: judged against ${evidencePath}, expected ${expectedPath}`];
	}
	const out: string[] = [];
	const ok = findings.length === 0;
	if (row.status === "pending" && ok)
		out.push(`${id}: pending but the capture passes (run --apply)`);
	if ((row.status === "pass" || row.status === "fail") && !ok) {
		out.push(`${id}: ${row.status} but capture fails: ${findings.join("; ")}`);
	}
	if (row.status === "pass" && row.candidate_evidence !== evidencePath) {
		out.push(
			`${id}: pass cites ${String(row.candidate_evidence)}, not ${evidencePath}`,
		);
	}
	return out;
}

function check(sets: Map<string, Row[]>, judged: JudgedRow[]): string[] {
	return judged.flatMap((j) => checkOneRow(j, sets));
}

function provisionalNote(evidencePath: string): string {
	if (evidencePath.endsWith("sessions-on.json")) return PROVISIONAL_NOTE_ON;
	if (evidencePath.endsWith("runtime-bash.json")) return PROVISIONAL_NOTE_BASH;
	return PROVISIONAL_NOTE_OFF;
}

function stripProvisionalNotes(notes: string): string {
	let out = notes;
	for (const fragment of [
		PROVISIONAL_NOTE_OFF,
		PROVISIONAL_NOTE_ON,
		PROVISIONAL_NOTE_BASH,
	]) {
		out = out.split(fragment).join(" ");
	}
	return out.replace(/\s+/g, " ").trim();
}

function passRow(row: Row, evidencePath: string): Row {
	const note = provisionalNote(evidencePath);
	const base = row.notes ? stripProvisionalNotes(String(row.notes)) : "";
	const slice = RUNTIME_CAPTURE_APPLY_SLICE_NOTES[row.id as string];
	const prefix = slice ? `${slice} ` : "";
	const notes = base
		? `${base} ${prefix}${note}`
		: slice
			? `${slice} ${note}`
			: note;
	return {
		...row,
		status: "pass",
		evidence: "executed",
		candidate_evidence: evidencePath,
		reference_evidence:
			row.reference_evidence ?? "rebuild/captures/reference-runtime.json",
		notes,
	};
}

function reconcilePass(
	judged: JudgedRow,
	sets: Map<string, Row[]>,
	dirty: Set<string>,
): boolean {
	const { id, findings, evidencePath } = judged;
	if (findings.length > 0) return false;
	const setName = RUNTIME_CAPTURE_ROW_SETS[id];
	if (!setName) return false;
	const rows = sets.get(setName);
	const index = rows?.findIndex((r) => r.id === id) ?? -1;
	if (!rows || index < 0) return false;
	const row = rows[index] as Row;
	if (row.status === "pending") {
		rows[index] = passRow(row, evidencePath);
		dirty.add(setName);
		return true;
	}
	if (row.status === "pass" && row.candidate_evidence !== evidencePath) {
		rows[index] = passRow(row, evidencePath);
		dirty.add(setName);
		return true;
	}
	if (
		row.status === "pass" &&
		row.candidate_evidence === evidencePath &&
		String(row.notes ?? "").includes(PROVISIONAL_NOTE_OFF) &&
		String(row.notes ?? "").includes(PROVISIONAL_NOTE_ON)
	) {
		rows[index] = passRow(row, evidencePath);
		dirty.add(setName);
		return true;
	}
	return false;
}

function writeDirtySets(sets: Map<string, Row[]>, dirty: Set<string>): void {
	for (const spec of readRegistry(REPO_ROOT).sets) {
		if (!dirty.has(spec.name)) continue;
		const rows = sets.get(spec.name);
		if (!rows) continue;
		writeFileSync(join(REPO_ROOT, "rebuild", spec.file), canonicalJsonl(rows));
	}
}

function apply(sets: Map<string, Row[]>, judged: JudgedRow[]): number {
	let updated = 0;
	const dirty = new Set<string>();
	for (const j of judged) {
		if (reconcilePass(j, sets, dirty)) updated++;
	}
	writeDirtySets(sets, dirty);
	return updated;
}

function main(): void {
	const judged = allJudged(REPO_ROOT);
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
		`${failing ? "FAIL" : "RAN"}|runtime-capture-rows|judged=${judged.length} findings=${problems.length}`,
	);
	if (failing) process.exit(1);
}

if (import.meta.main) main();
