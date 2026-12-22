// Which guest record each runtime row reads, and the notes and references the
// row generator writes.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CAPTURE_FILES,
	reconcileRow,
} from "../scripts/rebuild/13-runtime-capture-rows";
import {
	loadRuntimeCapture,
	PROVISIONAL_NOTE_GUEST,
	RUNTIME_CAPTURE_APPLY_SLICE_NOTES,
	RUNTIME_CAPTURE_EVIDENCE,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const GUEST_OFF = "rebuild/captures/guest/candidate-runtime.json";
const GUEST_ON = "rebuild/captures/guest/candidate-runtime-sessions-on.json";
const GUEST_BASH = "rebuild/captures/guest/candidate-runtime-bash.json";
const GUEST_REF = "rebuild/captures/guest/reference-runtime.json";

const SESSIONS_ON = [
	"ESS-login-shell-under-zmx",
	"ESS-marker-never-reaches-shell",
	"ESS-surface-id-is-uuid",
];

describe("the rows and their records", () => {
	test("each row reads the record of its run", () => {
		for (const [id, path] of Object.entries(RUNTIME_CAPTURE_EVIDENCE)) {
			const want = SESSIONS_ON.includes(id)
				? GUEST_ON
				: id === "ECA-shell-entry-bash"
					? GUEST_BASH
					: GUEST_OFF;
			expect(`${id} ${path}`).toBe(`${id} ${want}`);
		}
	});

	test("the generator reads every record a row cites", () => {
		expect([...CAPTURE_FILES].sort() as string[]).toEqual(
			[...new Set(Object.values(RUNTIME_CAPTURE_EVIDENCE))].sort(),
		);
	});

	test("a row passes exactly when its committed record satisfies its judge", () => {
		const status = new Map(
			["entry-identity", "entry-sessions", "entry-shell-cli"].flatMap((set) =>
				readFileSync(join(root, `rebuild/rows/${set}.jsonl`), "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line) as { id: string; status: string })
					.map((row) => [row.id, row.status] as const),
			),
		);
		for (const path of CAPTURE_FILES) {
			const capture = loadRuntimeCapture(root, path);
			expect(capture.capture?.provisional).toBe(false);
			for (const { id, findings } of runtimeCaptureFindings(
				capture,
				runtimeCaptureJudgeIdsForFile(path),
			))
				expect(`${id}: ${status.get(id)} ${findings.join("; ")}`).toBe(
					findings.length === 0
						? `${id}: pass `
						: `${id}: pending ${findings.join("; ")}`,
				);
		}
	});
});

describe("a judged row", () => {
	const SLICE = RUNTIME_CAPTURE_APPLY_SLICE_NOTES["ECA-reload"] as string;
	const pending = (over: Record<string, unknown> = {}) => ({
		id: "ECA-reload",
		status: "pending",
		evidence: "executed",
		check: "signed-app",
		candidate_evidence: GUEST_OFF,
		reference_evidence: null,
		notes: `Own note. ${SLICE} ${PROVISIONAL_NOTE_GUEST}`,
		...over,
	});
	const clean = {
		id: "ECA-reload",
		findings: [],
		evidencePath: GUEST_OFF,
		provisional: false,
	};

	test("cites the guest record and the guest reference, with no provisional note and its method note once", () => {
		const next = reconcileRow(pending(), clean);
		expect(next?.status).toBe("pass");
		expect(next?.candidate_evidence).toBe(GUEST_OFF);
		expect(next?.reference_evidence).toBe(GUEST_REF);
		const notes = String(next?.notes);
		expect(notes).not.toContain("Provisional:");
		expect(notes.split(SLICE).length - 1).toBe(1);
		expect(notes.startsWith("Own note.")).toBe(true);
		expect(next && reconcileRow(next, clean)).toBeNull();
	});

	test("keeps a reference of its own", () => {
		const next = reconcileRow(
			pending({ reference_evidence: "tests/194-rebuild-entry-points.test.ts" }),
			clean,
		);
		expect(next?.reference_evidence).toBe(
			"tests/194-rebuild-entry-points.test.ts",
		);
	});

	test("carries the guest note while its record's mark is true", () => {
		const next = reconcileRow(pending(), { ...clean, provisional: true });
		expect(String(next?.notes)).toContain(PROVISIONAL_NOTE_GUEST);
		const cleared = next && reconcileRow(next, clean);
		expect(String(cleared?.notes)).not.toContain("Provisional:");
	});
});
