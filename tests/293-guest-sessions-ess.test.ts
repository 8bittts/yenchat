import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	ESS_JUDGES,
	ESS_FILE as ESS_PATH,
	type EssJudge,
	essFindings,
	essJudgment,
	essText,
	type ScfRow,
	WAITS,
} from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	ADOPTION_LIMIT,
	SESSION_RUNS,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import {
	ESS_FILE as GT_ESS_FILE,
	GT_JUDGES,
} from "../scripts/rebuild/lib/guest-tests";
import { RUNTIME_CAPTURE_ROW_SETS } from "../scripts/rebuild/lib/runtime-capture-judges";

// The entry-sessions (ESS) rows that the session-case records judge
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest).

const ROOT = join(import.meta.dir, "..");
const ESS_FILE = "rebuild/rows/entry-sessions.jsonl";

type EssRow = Record<string, unknown> & {
	id: string;
	status: string;
	expected: string;
	fixture: string;
};

const essRows = (): EssRow[] =>
	readFileSync(join(ROOT, ESS_FILE), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as EssRow);

const rowOf = (id: string): EssRow => {
	const row = essRows().find((r) => r.id === id);
	if (!row) throw new Error(`no row ${id}`);
	return row;
};

describe("the orphan adoption row", () => {
	test("states the adoption limit and the sessions past it, not fixed counts", () => {
		const row = rowOf("ESS-orphan-adoption-after-crash");
		expect(row.expected).toContain(`adoption limit (${ADOPTION_LIMIT})`);
		expect(row.expected).toContain("past the limit");
		expect(row.expected).toContain("after the grace");
		expect(`${row.expected} ${row.fixture}`).not.toMatch(
			/\bexactly \d+|\bthe other \d+|\b\d+ persistent panes/,
		);
		expect(row.fixture).toContain(
			"more persistent panes than the adoption limit",
		);
	});
});

// The judge table: which session-case record judges each ESS row that the
// runtime captures do not, or what the row waits for (`_docs/16-rebuild.md`
// → Session contracts and faults in the guest).

const CAPTURED = Object.entries(RUNTIME_CAPTURE_ROW_SETS)
	.filter(([, set]) => set === "entry-sessions")
	.map(([id]) => id);
// The rows the guest run of the reference tests judges (`119-guest-tests.ts`).
const GUEST_TESTED = Object.keys(GT_JUDGES[GT_ESS_FILE] ?? {});
const SCF_FACTS = (
	JSON.parse(readFileSync(join(ROOT, "rebuild/sets.json"), "utf8")) as {
		sets: { name: string; enums?: Record<string, string[]> }[];
	}
).sets.find((s) => s.name === "session-cases")?.enums?.fact as string[];

describe("the ESS judge table", () => {
	test("covers every ESS row the runtime captures and the guest test run do not, once", () => {
		expect(ESS_PATH).toBe(ESS_FILE);
		expect(GT_ESS_FILE).toBe(ESS_FILE);
		const ids = essRows().map((r) => r.id);
		expect(
			[...Object.keys(ESS_JUDGES), ...CAPTURED, ...GUEST_TESTED].sort(),
		).toEqual([...ids].sort());
		for (const id of [...CAPTURED, ...GUEST_TESTED])
			expect(ESS_JUDGES[id]).toBeUndefined();
	});

	test("names declared runs and facts the session cases judge", () => {
		for (const [id, judge] of Object.entries(ESS_JUDGES))
			for (const by of judge.by) {
				expect({ id, run: SESSION_RUNS[by.run] !== undefined }).toEqual({
					id,
					run: true,
				});
				for (const fact of by.facts)
					expect({ id, fact, known: SCF_FACTS.includes(fact) }).toEqual({
						id,
						fact,
						known: true,
					});
			}
	});

	test("gives each row a record or a wait, and each wait its reason", () => {
		for (const [id, judge] of Object.entries(ESS_JUDGES)) {
			expect({ id, judged: judge.by.length > 0 || !!judge.waits }).toEqual({
				id,
				judged: true,
			});
			if (judge.waits) {
				expect(WAITS).toContain(judge.waits.for);
				expect(judge.waits.reason.trim().length).toBeGreaterThan(0);
			}
		}
	});

	test("judges a row by a run's facts only together with its control", () => {
		for (const [id, judge] of Object.entries(ESS_JUDGES))
			for (const by of judge.by.filter((b) => b.facts.length > 0)) {
				const family = SESSION_RUNS[by.run]?.family;
				const control = Object.entries(SESSION_RUNS).find(
					([, p]) => p.family === family && p.control,
				)?.[0];
				expect({
					id,
					control: judge.by.some((b) => b.run === control),
				}).toEqual({ id, control: true });
			}
	});

	test("keeps the XTVERSION row pending for the candidate build that carries 2.000 (ruling b)", () => {
		expect(ESS_JUDGES["ESS-xtversion-in-pre-upgrade-session"]?.waits?.for).toBe(
			"the candidate build that carries 2.000",
		);
	});

	test("keeps the observable halves pending with the half they lack (ruling 3)", () => {
		const longPath = ESS_JUDGES["ESS-long-socket-path-stays-ephemeral"];
		expect(longPath?.by.map((b) => b.run)).toContain("se-ops-candidate");
		expect(longPath?.waits?.for).toBe("a person");
		expect(longPath?.waits?.reason).toContain("error dialog");
		const reaper = ESS_JUDGES["ESS-reaper-runs-only-with-preference"];
		expect(reaper?.by.map((b) => b.run)).toContain("se-ops-candidate");
		expect(reaper?.waits?.for).toBe("another signed identity");
		expect(reaper?.waits?.reason).toContain("verify copy");
	});

	test("keeps the second Mac, a person and the tools base as waits", () => {
		expect(ESS_JUDGES["ESS-two-mac-end-to-end"]?.waits?.for).toBe(
			"the second Mac",
		);
		expect(ESS_JUDGES["ESS-password-detection-in-session"]?.waits?.for).toBe(
			"a person",
		);
		expect(ESS_JUDGES["ESS-cli-kill-local"]?.waits?.for).toBe("the tools base");
	});
});

describe("the ESS judgment of one row", () => {
	const RUN = "se-ops-candidate";
	const CONTROL = "se-ops-control";
	const judge: EssJudge = {
		by: [
			{ run: RUN, facts: ["close-ends"] },
			{ run: CONTROL, facts: [] },
		],
	};
	const scf = (over: Partial<ScfRow> = {}): ScfRow => ({
		run: RUN,
		session: "k",
		stage: "swept",
		fact: "close-ends",
		result: "holds",
		cause: "none",
		observed: "ended",
		record: `rebuild/guest/sessions/${RUN}.json`,
		...over,
	});
	const control = scf({
		run: CONTROL,
		result: "fails",
		record: `rebuild/guest/sessions/${CONTROL}.json`,
	});

	test("passes when every named fact holds and every named record stands", () => {
		expect(essJudgment(judge, [scf(), control], new Map())).toEqual({
			status: "pass",
			evidence: "executed",
			candidate_evidence: `rebuild/guest/sessions/${RUN}.json, rebuild/guest/sessions/${CONTROL}.json`,
			notes: `Judged by ${RUN} (close-ends) and ${CONTROL} (the control stands).`,
		});
	});

	test("stays pending while a named record awaits its first run", () => {
		const got = essJudgment(
			judge,
			[control],
			new Map([[RUN, "waits for its first guest run"]]),
		);
		expect(got.status).toBe("pending");
		expect(got.candidate_evidence).toBeNull();
		expect(got.notes).toBe(`Pending: ${RUN} waits for its first guest run.`);
	});

	test("stays pending, never fail, when a named fact fails", () => {
		const got = essJudgment(
			judge,
			[scf({ result: "fails", observed: "alive" }), control],
			new Map(),
		);
		expect(got.status).toBe("pending");
		expect(got.notes).toBe(
			`Pending: ${RUN} k.swept.close-ends fails (alive); a fail goes to the lead before it reaches this row.`,
		);
	});

	test("takes the planned failure of a killed session as expected", () => {
		const kill: EssJudge = {
			by: [
				{ run: "se-upgrade-killone", facts: ["daemon"] },
				{ run: "se-relaunch-control", facts: [] },
			],
		};
		const got = essJudgment(
			kill,
			[
				scf({
					run: "se-upgrade-killone",
					session: "a",
					fact: "daemon",
					result: "fails",
					cause: "killed-before-relaunch",
				}),
				scf({ run: "se-relaunch-control", fact: "daemon", result: "fails" }),
			],
			new Map(),
		);
		expect(got.status).toBe("pass");
	});

	test("stays pending when a named run has no row of a named fact", () => {
		const got = essJudgment(
			judge,
			[scf({ fact: "undo-keeps" }), control],
			new Map(),
		);
		expect(got.status).toBe("pending");
		expect(got.notes).toBe(`Pending: ${RUN} has no close-ends fact.`);
	});

	test("stays pending with the wait, and says how the observed half stands", () => {
		const got = essJudgment(
			{
				...judge,
				waits: { for: "a person", reason: "A person sees no dialog." },
			},
			[scf(), control],
			new Map(),
		);
		expect(got).toEqual({
			status: "pending",
			evidence: "source-inspected",
			candidate_evidence: null,
			notes: `Pending: waits for a person. A person sees no dialog. The observed half holds in ${RUN} (close-ends) and ${CONTROL} (the control stands).`,
		});
	});

	test("stays pending while a named record does not stand", () => {
		const got = essJudgment(
			judge,
			[scf(), control],
			new Map([[CONTROL, "has 3 findings in 99-guest-sessions.ts --check"]]),
		);
		expect(got.notes).toBe(
			`Pending: ${CONTROL} has 3 findings in 99-guest-sessions.ts --check.`,
		);
	});
});

describe("the ESS rows file", () => {
	test("changes only the judged rows, and only their outcome fields", () => {
		const text = readFileSync(join(ROOT, ESS_FILE), "utf8");
		const next = essText(text, [], new Map());
		const before = new Map(essRows().map((r) => [r.id, r]));
		for (const line of next.trim().split("\n")) {
			const row = JSON.parse(line) as EssRow;
			const old = before.get(row.id) as EssRow;
			const strip = (r: EssRow) => {
				const {
					status: _s,
					evidence: _e,
					candidate_evidence: _c,
					notes: _n,
					...rest
				} = r;
				return rest;
			};
			expect(strip(row)).toEqual(strip(old));
			if (CAPTURED.includes(row.id)) expect(row).toEqual(old);
		}
	});

	test("is what the table gives for the committed records", () => {
		expect(essFindings(ROOT)).toEqual([]);
	});
});

describe("ruling (a): zmx protocol versions", () => {
	const doc = readFileSync(join(ROOT, "_docs/16-rebuild.md"), "utf8");
	const security = readFileSync(join(ROOT, "_docs/04-security.md"), "utf8");

	test("are closed by a recorded delegated decision that cites the upgrade floor", () => {
		const start = doc.indexOf("Old and new zmx protocol versions are closed");
		expect(start).toBeGreaterThan(-1);
		const decision = doc.slice(start, doc.indexOf("\n\n", start));
		expect(decision).toContain("under the operator's delegation");
		expect(decision).toContain("[Upgrade from 1.313](#upgrade-from-1313)");
		expect(decision).toContain("v1.0.2");
		expect(decision).toContain("no older DMG is pinned");
	});

	test("cite a floor the doc defines and a zmx pin the security doc holds", () => {
		expect(doc).toContain("\n## Upgrade from 1.313\n");
		expect(doc).toContain(
			"The floor: an upgrade accepts the state, config and live sessions of 1.313 and every later release, and nothing older.",
		);
		expect(security).toContain("zmx_version=v1.0.2");
	});
});

describe("the lead's rulings on the stopped rows", () => {
	test("ruling 5: after the window names probe, the rollback runs judge the rollback row", () => {
		const row = ESS_JUDGES["ESS-rollback-after-candidate-state"];
		expect(row?.waits).toBeUndefined();
		expect(row?.by).toContainEqual({
			run: "se-rollback-names",
			facts: ["no-config-errors"],
		});
		expect(row?.by).toContainEqual({
			run: "se-rollback-names-control",
			facts: [],
		});
		expect(WAITS as readonly string[]).not.toContain(
			"a guest probe of the window names",
		);
	});

	test("ruling 1: the Quick Terminal row waits for a person, because its fixture is the global key", () => {
		const qt = ESS_JUDGES["ESS-quick-terminal-reattach"];
		expect(qt?.waits?.for).toBe("a person");
		expect(qt?.waits?.reason).toContain("Ctrl + Backtick");
	});

	test("ruling on question 1: the remote pane rows wait for a person, because a remote pane opens only by a key or a click", () => {
		for (const id of [
			"ESS-quit-skips-remote-pane",
			"ESS-remote-pane-restore",
			"ESS-remote-pane-split-is-local",
		]) {
			expect({ id, for: ESS_JUDGES[id]?.waits?.for }).toEqual({
				id,
				for: "a person",
			});
			expect(ESS_JUDGES[id]?.waits?.reason).toContain(
				"only from the palette or the Hosts sidebar",
			);
			expect(ESS_JUDGES[id]?.waits?.reason).toContain(
				"one-time and in-process",
			);
		}
	});
});
