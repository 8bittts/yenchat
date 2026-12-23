// The record of what a person saw and of the runs that write no record
// (`_docs/16-rebuild.md` → What a person saw). It must end every wait that
// nothing else can end, for the one image that was looked at and no other.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Row } from "../scripts/lib/rebuild-data";
import {
	ESS_JUDGES,
	essJudgment,
} from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	HAND_RECORD,
	HAND_RUNS,
	type HandRecord,
	ranEnds,
	readHandRecord,
	seenEnds,
	waitsAt,
	withRun,
	withSeen,
} from "../scripts/rebuild/lib/hand-record";
import { GATES_RECORD } from "../scripts/rebuild/lib/release-gates";
import { waitRows, waitWrites } from "../scripts/rebuild/lib/row-waits";

const root = join(import.meta.dir, "..");
const DAY = "2026-12-23";
const STEP = "person: step 2 of the sitting: see the tab bar";
const CHECK = "person: check 1 on this Mac: hear the sound";
const empty: HandRecord = { image_sha256: "a".repeat(64), seen: {}, ran: {} };
const rows: Row[] = [
	{ id: "EWS-one", status: "pending", waits_for: [STEP, "suite A"] },
	{ id: "EWS-two", status: "pending", waits_for: [STEP] },
	{ id: "EWS-three", status: "pending", waits_for: [CHECK] },
	{ id: "EWS-done", status: "pass" },
];
const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

describe("what a person saw", () => {
	test("ends the waits of that place, and no other row's", () => {
		const seen = withSeen(empty, rows, "step 2", [], DAY).seen;
		expect(seen).toEqual({
			"EWS-one": { [STEP]: DAY },
			"EWS-two": { [STEP]: DAY },
		});
	});

	test("leaves out each row that was not so, and keeps what was seen before", () => {
		const first = withSeen(empty, rows, "step 2", ["EWS-one"], DAY);
		const both = withSeen(first, rows, "check 1", [], DAY);
		expect(Object.keys(both.seen)).toEqual(["EWS-two", "EWS-three"]);
	});

	test("is refused for a place or a row that nobody waits for", () => {
		expect(() => withSeen(empty, rows, "step 1", [], DAY)).toThrow(
			"no row waits for step 1",
		);
		// "step 1" must not take the waits of step 12.
		const twelve = [{ ...rows[1], waits_for: [STEP.replace("2", "12")] }];
		expect(waitsAt(twelve as Row[], "step 1")).toEqual([]);
		expect(() => withSeen(empty, rows, "step 2", ["EWS-three"], DAY)).toThrow(
			"EWS-three does not wait for step 2",
		);
	});

	test("counts for the words that the person was given, not for later ones", () => {
		const id = "EWS-one";
		const ends = seenEnds(withSeen(empty, rows, "step 2", [], DAY))[id];
		expect(ends?.[STEP]).toEqual({ file: HAND_RECORD, by: `step 2 on ${DAY}` });
		expect(ends?.[`${STEP} in both themes`]).toBeUndefined();
	});
});

describe("a run that writes no record", () => {
	const [command = ""] = HAND_RUNS;

	test("counts only with a log that ends with exit=0", () => {
		const ran = withRun(empty, command, "all good\nexit=0\n", DAY);
		expect(ranEnds(ran)[`run ${command}`]?.file).toBe(HAND_RECORD);
		for (const log of ["", "exit=0\n", "bad\nexit=1\n", "exit=0\nmore\n"])
			expect(() => withRun(empty, command, log, DAY), log).toThrow("exit=0");
	});

	test("is one of the runs that nothing else records", () => {
		expect(() =>
			withRun(empty, "scripts/05-detect-failures.sh", "ok\nexit=0\n", DAY),
		).toThrow("is no run that this record holds");
	});
});

describe("the record", () => {
	const make = (image: string, gates: string): string => {
		const at = mkdtempSync(join(tmpdir(), "yen-hand-"));
		roots.push(at);
		for (const [path, value] of [
			[HAND_RECORD, { ...empty, image_sha256: image }],
			[GATES_RECORD, { image_sha256: gates }],
		] as const) {
			mkdirSync(dirname(join(at, path)), { recursive: true });
			writeFileSync(join(at, path), JSON.stringify(value));
		}
		return at;
	};

	test("holds for the image of the release gates only", () => {
		expect(readHandRecord(make("a", "a"))).not.toBeNull();
		expect(readHandRecord(make("a", "b"))).toBeNull();
	});

	test("can end every wait for a person", () => {
		const all = waitWrites(root).flatMap((w) => w.rows);
		const waits = all.flatMap((r) =>
			((r.waits_for ?? []) as string[]).map((wait) => ({
				id: String(r.id),
				wait,
			})),
		);
		const person = waits.filter((w) => w.wait.startsWith("person: "));
		const places = new Set(
			person.map(({ wait }) => /(?:step|check) \d+/.exec(wait)?.[0] ?? wait),
		);
		const full = [...places].reduce(
			(record, place) => withSeen(record, all, place, [], DAY),
			empty,
		);
		const ends = seenEnds(full);
		expect(person.filter(({ id, wait }) => !ends[id]?.[wait])).toEqual([]);
		// What is left of each row is then a run, a suite or nothing.
		expect(
			waitRows(all, null, {}, ends)
				.flatMap((r) => (r.waits_for ?? []) as string[])
				.filter((w) => w.startsWith("person: ")),
		).toEqual([]);
	});
});

describe("a guest row with a person's half", () => {
	const id = "ESS-end-all-sessions";
	const judge = ESS_JUDGES[id];
	if (!judge?.waits) throw new Error(`${id} has no person's half`);
	const wait = `person: ${judge.waits.person}`;
	const seen = { [wait]: { file: HAND_RECORD, by: `step 5 on ${DAY}` } };
	const scf = judge.by.flatMap(({ run, facts, sessions }) =>
		facts.map((fact) => ({
			run,
			session: sessions?.[0] ?? "app",
			stage: "run",
			fact,
			result: "holds",
			cause: "none",
			observed: "",
			record: `${run}.json`,
		})),
	) as Parameters<typeof essJudgment>[1];

	test("passes only when the runs hold and the person saw it", () => {
		const outcome = (facts: typeof scf, ends: typeof seen | undefined) =>
			essJudgment(judge, facts, new Map(), ends).status;
		expect(outcome(scf, undefined)).toBe("pending");
		if (judge.by.length > 0) expect(outcome([], seen)).toBe("pending");
		expect(outcome(scf, seen)).toBe("pass");
		const { candidate_evidence, notes } = essJudgment(
			judge,
			scf,
			new Map(),
			seen,
		);
		expect(candidate_evidence).toContain(HAND_RECORD);
		expect(notes).toContain(`Seen by a person at step 5 on ${DAY}.`);
	});
});
