// The non-web runtime rows read the guest records and the guest 1.313
// reference; the web and link rows stay on the host records, which stay
// provisional. A moved row's notes carry no provisional note when its guest
// record's mark is false, and its method note appears once.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	CAPTURE_FILES,
	reconcileRow,
} from "../scripts/rebuild/13-runtime-capture-rows";
import {
	loadRuntimeCapture,
	PROVISIONAL_NOTE_GUEST,
	PROVISIONAL_NOTE_OFF,
	RUNTIME_CAPTURE_APPLY_SLICE_NOTES,
	RUNTIME_CAPTURE_EVIDENCE,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const HOST_OFF = "rebuild/captures/candidate-runtime.json";
const HOST_ON = "rebuild/captures/candidate-runtime-sessions-on.json";
const HOST_BASH = "rebuild/captures/candidate-runtime-bash.json";
const HOST_REF = "rebuild/captures/reference-runtime.json";
const GUEST_OFF = "rebuild/captures/guest/candidate-runtime.json";
const GUEST_ON = "rebuild/captures/guest/candidate-runtime-sessions-on.json";
const GUEST_BASH = "rebuild/captures/guest/candidate-runtime-bash.json";
const GUEST_REF = "rebuild/captures/guest/reference-runtime.json";

const WEB_AND_LINKS = [
	"ECA-terminal-links",
	"ECA-web-open",
	"ECA-web-open-split",
	"ECA-web-stateful-targets",
	"ECA-web-status",
];
const SESSIONS_ON = [
	"ESS-login-shell-under-zmx",
	"ESS-marker-never-reaches-shell",
	"ESS-surface-id-is-uuid",
];

describe("the row move", () => {
	test("the web and link rows read the host record; every other row reads a guest record", () => {
		for (const [id, path] of Object.entries(RUNTIME_CAPTURE_EVIDENCE)) {
			const want = WEB_AND_LINKS.includes(id)
				? HOST_OFF
				: SESSIONS_ON.includes(id)
					? GUEST_ON
					: id === "ECA-shell-entry-bash"
						? GUEST_BASH
						: GUEST_OFF;
			expect(`${id} ${path}`).toBe(`${id} ${want}`);
		}
		expect(runtimeCaptureJudgeIdsForFile(HOST_OFF).sort()).toEqual(
			WEB_AND_LINKS,
		);
		expect(runtimeCaptureJudgeIdsForFile(HOST_ON)).toEqual([]);
		expect(runtimeCaptureJudgeIdsForFile(HOST_BASH)).toEqual([]);
		// Decision ide-removal retired EID-yen-ide-last-status, so its judge left.
		expect(runtimeCaptureJudgeIdsForFile(GUEST_OFF)).toHaveLength(29);
	});

	test("the generator reads every record a row cites, and not the host record, whose rows went with the browser", () => {
		const cited = new Set(Object.values(RUNTIME_CAPTURE_EVIDENCE));
		cited.delete(HOST_OFF);
		expect([...CAPTURE_FILES].sort() as string[]).toEqual([...cited].sort());
	});

	test("each committed guest record satisfies the judges of the rows that read it", () => {
		for (const path of [GUEST_OFF, GUEST_ON, GUEST_BASH]) {
			const capture = loadRuntimeCapture(root, path);
			expect(capture.capture?.provisional).toBe(false);
			for (const { id, findings } of runtimeCaptureFindings(
				capture,
				runtimeCaptureJudgeIdsForFile(path),
			)) {
				// The sessions-off record holds the IDE-era candidate, whose shell
				// still exported YEN_IDE_LAST_STATUS, so that one judge waits for
				// the next signed build's capture and fails on nothing else.
				if (path === GUEST_OFF && id === "EID-no-other-yen-variables") {
					expect(findings).toHaveLength(1);
					expect(String(findings[0])).toContain("YEN_IDE_LAST_STATUS");
					continue;
				}
				expect(`${id}: ${findings.join("; ")}`).toBe(`${id}: `);
			}
		}
	});
});

describe("a moved row", () => {
	const SLICE = RUNTIME_CAPTURE_APPLY_SLICE_NOTES["ECA-reload"] as string;
	const LEGACY_REFERENCE =
		"Provisional: the reference capture ran with persistent sessions off (rebuild/captures/reference-runtime.json → fixture.persistent_sessions); repeat with sessions on before freezing.";
	const hostRow = (over: Record<string, unknown> = {}) => ({
		id: "ECA-reload",
		status: "pass",
		evidence: "executed",
		check: "signed-app",
		candidate_evidence: HOST_OFF,
		reference_evidence: HOST_REF,
		notes: `Own note. ${SLICE} ${PROVISIONAL_NOTE_OFF}`,
		...over,
	});
	const clean = {
		id: "ECA-reload",
		findings: [],
		evidencePath: GUEST_OFF,
		provisional: false,
	};

	test("cites the guest record and the guest reference, with no provisional note and its method note once", () => {
		const next = reconcileRow(hostRow(), clean);
		expect(next?.status).toBe("pass");
		expect(next?.candidate_evidence).toBe(GUEST_OFF);
		expect(next?.reference_evidence).toBe(GUEST_REF);
		const notes = String(next?.notes);
		expect(notes).not.toContain("Provisional:");
		expect(notes.split(SLICE).length - 1).toBe(1);
		expect(notes.startsWith("Own note.")).toBe(true);
		expect(next && reconcileRow(next, clean)).toBeNull();
	});

	test("drops the host reference's provisional note", () => {
		const next = reconcileRow(
			hostRow({ id: "EID-term", notes: LEGACY_REFERENCE }),
			{ ...clean, id: "EID-term" },
		);
		expect(String(next?.notes)).not.toContain("Provisional:");
		expect(next?.reference_evidence).toBe(GUEST_REF);
	});

	test("keeps a reference that is not the host record", () => {
		const next = reconcileRow(
			hostRow({ reference_evidence: "tests/189-welcome-banner.test.ts" }),
			clean,
		);
		expect(next?.reference_evidence).toBe("tests/189-welcome-banner.test.ts");
	});

	test("carries the guest note while its record's mark is true", () => {
		const next = reconcileRow(hostRow(), { ...clean, provisional: true });
		expect(String(next?.notes)).toContain(PROVISIONAL_NOTE_GUEST);
		const cleared = next && reconcileRow(next, clean);
		expect(String(cleared?.notes)).not.toContain("Provisional:");
	});

	test("a host row keeps its host reference and its provisional note", () => {
		const next = reconcileRow(
			hostRow({ status: "pending", id: "ECA-web-open" }),
			{ id: "ECA-web-open", findings: [], evidencePath: HOST_OFF },
		);
		expect(next?.reference_evidence).toBe(HOST_REF);
		expect(String(next?.notes)).toContain(PROVISIONAL_NOTE_OFF);
	});
});
