// Which guest record each runtime row reads, and the notes and references the
// row generator writes.

import { describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CAPTURE_FILES,
	judgedRows,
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
const GUEST_REF = "rebuild/captures/guest/reference-runtime.json";

describe("the rows and their records", () => {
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

describe("a record that is not the candidate's", () => {
	const SIGNED = "rebuild/build/candidate/signed.json";
	const BASH = "rebuild/captures/guest/candidate-runtime-bash.json";

	/** The judgments of the rows, over a copy of the records that `change` edits. */
	function judged(change?: (root: string) => void): Map<string, string[]> {
		const copy = mkdtempSync(join(tmpdir(), "yen-291-"));
		try {
			for (const path of [...CAPTURE_FILES, SIGNED])
				cpSync(join(root, path), join(copy, path), { recursive: true });
			change?.(copy);
			return new Map(judgedRows(copy).map((j) => [j.id, j.findings]));
		} finally {
			rmSync(copy, { recursive: true, force: true });
		}
	}
	const ids = Object.keys(RUNTIME_CAPTURE_EVIDENCE).sort();

	test("the kept records judge every row, and find nothing", () => {
		const kept = judged();
		expect([...kept.keys()].sort()).toEqual(ids);
		expect([...kept.values()].flat()).toEqual([]);
	});

	test("a record that is not there fails its rows, and no row is left out", () => {
		const kept = judged((copy) => rmSync(join(copy, BASH)));
		expect([...kept.keys()].sort()).toEqual(ids);
		expect(kept.get("ECA-shell-entry-bash")).toEqual([
			`${BASH} does not exist`,
		]);
	});

	test("a record of another build fails its rows", () => {
		const kept = judged((copy) => {
			const signed = JSON.parse(readFileSync(join(copy, SIGNED), "utf8"));
			signed.source.commit = "f".repeat(40);
			writeFileSync(join(copy, SIGNED), JSON.stringify(signed));
		});
		for (const id of ids)
			expect(kept.get(id)?.join()).toMatch(
				/the copy carries commit \w{7}, not fffffff$/,
			);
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

	test("drops the reason it was pending, also from a row that passed with it", () => {
		const failed = reconcileRow(
			{ ...pending(), status: "pass" },
			{ ...clean, findings: ["operator state changed (1 paths)"] },
		) as ReturnType<typeof pending>;
		expect(failed.notes).toStartWith("Pending: ");
		for (const status of ["pending", "pass"]) {
			const next = reconcileRow({ ...failed, status }, clean);
			expect(next).toMatchObject({ status: "pass", notes: SLICE });
			expect(next && reconcileRow(next, clean)).toBeNull();
		}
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
