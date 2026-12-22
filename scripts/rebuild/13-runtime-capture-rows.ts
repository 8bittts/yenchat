// Judge signed-app matrix rows against the committed guest runtime captures,
// citing the guest 1.313 record as their reference. A row carries a
// provisional note only while its record's capture.provisional is true.
//
//   bun scripts/rebuild/13-runtime-capture-rows.ts --check
//   bun scripts/rebuild/13-runtime-capture-rows.ts --apply
//
// --check fails when a judged row is still pending but the capture satisfies it,
// or when a judged row is pass/fail and the capture no longer satisfies it.
// --apply marks pending rows pass when the capture satisfies them, and pass
// rows pending when it no longer does.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	type Row,
	readRegistry,
	validateRebuildData,
} from "../lib/rebuild-data";
import { REPO_ROOT } from "./lib/host";
import {
	loadRuntimeCapture,
	PROVISIONAL_NOTE_GUEST,
	RUNTIME_CAPTURE_APPLY_SLICE_NOTES,
	RUNTIME_CAPTURE_EVIDENCE,
	RUNTIME_CAPTURE_JUDGES,
	RUNTIME_CAPTURE_ROW_SETS,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "./lib/runtime-capture-judges";

export const CAPTURE_FILES = [
	"rebuild/captures/guest/candidate-runtime.json",
	"rebuild/captures/guest/candidate-runtime-sessions-on.json",
	"rebuild/captures/guest/candidate-runtime-bash.json",
] as const;

const GUEST_REFERENCE = "rebuild/captures/guest/reference-runtime.json";

export interface JudgedRow {
	id: string;
	findings: string[];
	evidencePath: string;
	/** The record's capture.provisional. */
	provisional?: boolean | undefined;
}

export function judgedRows(root: string): JudgedRow[] {
	const out: JudgedRow[] = [];
	for (const path of CAPTURE_FILES) {
		if (!existsSync(join(root, path))) continue;
		const judgeIds = runtimeCaptureJudgeIdsForFile(path);
		if (judgeIds.length === 0) continue;
		const capture = loadRuntimeCapture(root, path);
		for (const { id, findings } of runtimeCaptureFindings(capture, judgeIds)) {
			const provisional = capture.capture?.provisional !== false;
			out.push({ id, findings, evidencePath: path, provisional });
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

function provisionalNote(judged: JudgedRow): string {
	return judged.provisional === false ? "" : PROVISIONAL_NOTE_GUEST;
}

function stripProvisionalNote(notes: string): string {
	return notes
		.split(PROVISIONAL_NOTE_GUEST)
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

function passRow(row: Row, judged: JudgedRow): Row {
	const { evidencePath } = judged;
	const note = provisionalNote(judged);
	const slice = RUNTIME_CAPTURE_APPLY_SLICE_NOTES[row.id as string] ?? "";
	const kept = isPendingNote(row.notes) ? "" : String(row.notes ?? "");
	let base = stripProvisionalNote(kept);
	if (slice) base = base.split(slice).join(" ").replace(/\s+/g, " ").trim();
	const notes = [base, slice, note].filter(Boolean).join(" ");
	return {
		...row,
		status: "pass",
		evidence: "executed",
		candidate_evidence: evidencePath,
		reference_evidence: row.reference_evidence ?? GUEST_REFERENCE,
		notes,
	};
}

/** Whether this generator wrote the notes as the reason that a row is pending. */
function isPendingNote(notes: unknown): boolean {
	return /^Pending: \S+ does not satisfy the row\. /.test(String(notes ?? ""));
}

/** A row whose notes miss the provisional note its record gives, or keep one it does not give. */
function provisionalNoteStale(row: Row, judged: JudgedRow): boolean {
	const noted = String(row.notes ?? "").includes(PROVISIONAL_NOTE_GUEST);
	return noted !== (provisionalNote(judged) !== "");
}

/**
 * A pass row the capture no longer satisfies returns to pending; its notes
 * list every finding.
 */
function pendingPrefix(evidencePath: string): string {
	return `Pending: ${evidencePath} does not satisfy the row.`;
}

function pendingRow(row: Row, judged: JudgedRow): Row {
	const method = RUNTIME_CAPTURE_APPLY_SLICE_NOTES[row.id as string] ?? "";
	return {
		...row,
		status: "pending",
		evidence: "executed",
		candidate_evidence: judged.evidencePath,
		reference_evidence: row.reference_evidence ?? GUEST_REFERENCE,
		notes:
			`${pendingPrefix(judged.evidencePath)} Not observed: ${judged.findings.join("; ")}. ${method}`
				.replace(/\s+/g, " ")
				.trim(),
	};
}

/**
 * A row the capture does not satisfy: a pass row returns to pending, and a
 * pending row this generator wrote gets its notes renewed; a pending row
 * with notes of its own is left alone.
 */
function reconcileFailing(row: Row, judged: JudgedRow): Row | null {
	if (row.status === "pass") return pendingRow(row, judged);
	const notes = String(row.notes ?? "");
	if (
		row.status !== "pending" ||
		!notes.startsWith(pendingPrefix(judged.evidencePath))
	)
		return null;
	const next = pendingRow(row, judged);
	return next.notes === notes ? null : next;
}

/** The row's next state for one judgment, or null when it stays as it is. */
export function reconcileRow(row: Row, judged: JudgedRow): Row | null {
	const { findings, evidencePath } = judged;
	if (findings.length > 0) return reconcileFailing(row, judged);
	if (row.status === "pending") return passRow(row, judged);
	if (row.status !== "pass") return null;
	if (row.candidate_evidence !== evidencePath) return passRow(row, judged);
	if (provisionalNoteStale(row, judged) || isPendingNote(row.notes))
		return passRow(row, judged);
	return null;
}

function reconcilePass(
	judged: JudgedRow,
	sets: Map<string, Row[]>,
	dirty: Set<string>,
): boolean {
	const setName = RUNTIME_CAPTURE_ROW_SETS[judged.id];
	if (!setName) return false;
	const rows = sets.get(setName);
	const index = rows?.findIndex((r) => r.id === judged.id) ?? -1;
	if (!rows || index < 0) return false;
	const next = reconcileRow(rows[index] as Row, judged);
	if (!next) return false;
	rows[index] = next;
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
	const judged = judgedRows(REPO_ROOT);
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
