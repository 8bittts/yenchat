import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readRegistry } from "../scripts/lib/rebuild-data";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	type FactResult,
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	AWAITING,
	KILLED_CAUSE,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
	SURVIVE,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { simulatedRecord } from "./fixtures/session-case-sim";
import { copyPins } from "./fixtures/signed-copy";

// An upgrade with one daemon killed before the relaunch (`_docs/16-rebuild.md`
// → Session contracts and faults in the guest): the killed session must fail
// its daemon, shell, trap and counter facts although the restored pane gets a
// new session under the same name, and every other session must hold.

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const RUN = "se-upgrade-killone";
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run = RUN) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;
const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const name = (f: FactResult) => `${f.session}.${f.stage}.${f.fact}`;

type Change = (r: SessionCaseRecord) => void;

const files = (change: Change = () => undefined): CaseFile[] =>
	Object.keys(SESSION_RUNS).map((run) => {
		const r = good(run);
		if (run === RUN) {
			change(r);
			r.facts = judge(r, planOf(RUN));
		}
		return { path: `${SESSIONS_DIR}/${run}.json`, text: canonicalJson(r) };
	});
const findings = (list: CaseFile[]) =>
	caseFindings(list, caseRows(list, []), pins, [], [], {}).map((f) =>
		f.replace(`${SESSIONS_DIR}/${RUN}.json: `, ""),
	);

describe("the upgrade with one daemon killed", () => {
	test("goes from 1.313 to the candidate by a quit, with the daemon of pane a killed while no app runs", () => {
		const plan = planOf(RUN);
		expect(plan).toMatchObject({
			family: "relaunch",
			start: "release",
			control: false,
			killed: "a",
			relaunches: [{ to: "candidate", end: "quit" }],
			faults: [{ label: "a", fault: "stale-socket" }],
		});
		expect(plan.panes.map((p) => p.label)).toEqual(["a", "b", "c", "d"]);
	});

	test("has its committed record and no longer awaits one", () => {
		expect(existsSync(join(ROOT, SESSIONS_DIR, `${RUN}.json`))).toBe(true);
		expect(Object.keys(AWAITING)).not.toContain(RUN);
	});

	test("fails the killed session's survival facts and holds every other fact", () => {
		const facts = judge(good(), planOf(RUN));
		const killed = facts.filter(
			(f) =>
				f.session === "a" && (SURVIVE as readonly string[]).includes(f.fact),
		);
		expect(killed.map((f) => f.fact).sort()).toEqual([...SURVIVE].sort());
		expect(killed.every((f) => !f.holds)).toBe(true);
		expect(
			facts
				.filter((f) => !killed.includes(f))
				.filter((f) => !f.holds)
				.map(name),
		).toEqual([]);
	});

	test("judges the killed pane by its fresh shell, not by the old shell's answers", () => {
		const facts = judge(good(), planOf(RUN)).filter((f) => f.session === "a");
		expect(facts.map((f) => f.fact).sort()).toEqual(
			[...SURVIVE, "fresh-shell"].sort(),
		);
		expect(facts.find((f) => f.fact === "fresh-shell")?.holds).toBe(true);
	});

	test("the restored pane's same-name session is what the record sees", () => {
		const r = good();
		const f = must(r.found?.["t1.a"]);
		const pane = must(r.panes.find((p) => p.label === "a"));
		expect(f.session).toBe(pane.session);
		expect(f.pid).not.toBe(pane.pid);
	});
});

describe("the fresh shell of the killed pane", () => {
	const conditions: [string, Change][] = [
		[
			"no new shell",
			(r) => {
				must(r.found?.["t1.a"]).found = false;
			},
		],
		[
			"the old shell",
			(r) => {
				must(r.found?.["t1.a"]).pid = must(
					r.panes.find((p) => p.label === "a"),
				).pid;
			},
		],
		[
			"another folder",
			(r) => {
				must(r.found?.["t1.a"]).folder = "work/b";
			},
		],
		[
			"another session",
			(r) => {
				must(r.found?.["t1.a"]).session =
					"ABCDEF01-2222-4333-8444-555555555555";
			},
		],
		[
			"no daemon",
			(r) => {
				must(r.found?.["t1.a"]).under_zmx = false;
			},
		],
		[
			"no socket",
			(r) => {
				must(r.found?.["t1.a"]).socket = "absent";
			},
		],
	];
	for (const [why, change] of conditions)
		test(`fails with ${why}`, () => {
			const r = good();
			change(r);
			expect(
				judge(r, planOf(RUN)).find((f) => name(f) === "a.t1.fresh-shell")
					?.holds,
			).toBe(false);
		});
});

describe("the check of the killed run", () => {
	test("passes a record that keeps the contract", () => {
		expect(findings(files()).filter((f) => f.includes(RUN))).toEqual([]);
		expect(findings(files())).toEqual([]);
	});

	test("fails when a survival fact of the killed session holds", () => {
		const out = findings(
			files((r) => {
				const g = must(r.looks.g1?.sessions.a);
				const t = must(r.looks.t1?.sessions.a);
				t.daemon = { ...g.daemon };
			}),
		);
		expect(
			out.filter((f) => f.startsWith("the killed session a holds")),
		).toEqual([expect.stringMatching(/^the killed session a holds daemon: /)]);
	});

	test("needs a cause for a failing fact of another session", () => {
		expect(
			findings(
				files((r) => {
					must(r.looks.t1?.sessions.b).daemon.alive = false;
				}),
			),
		).toContain(
			`b.t1.daemon fails with no cause: ${
				judge(
					(() => {
						const r = good();
						must(r.looks.t1?.sessions.b).daemon.alive = false;
						return r;
					})(),
					planOf(RUN),
				).find((f) => name(f) === "b.t1.daemon")?.observed
			}`,
		);
	});

	test("needs a cause when the fresh shell fails", () => {
		expect(
			findings(
				files((r) => {
					must(r.found?.["t1.a"]).found = false;
				}),
			),
		).toContain("a.t1.fresh-shell fails with no cause: not found");
	});

	test("writes the killed facts as failing by the planned kill", () => {
		const rows = caseRows(files(), [])
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Record<string, string>)
			.filter((r) => r.run === RUN);
		const killed = rows.filter(
			(r) =>
				r.session === "a" &&
				(SURVIVE as readonly string[]).includes(r.fact ?? ""),
		);
		expect(killed.length).toBe(SURVIVE.length);
		for (const r of killed)
			expect(r).toMatchObject({
				result: "fails",
				cause: KILLED_CAUSE,
				control: "no",
			});
		expect(
			rows.filter((r) => !killed.includes(r)).every((r) => r.cause === "none"),
		).toBe(true);
	});
});

describe("the session-case row set", () => {
	const spec = must(
		readRegistry(ROOT).sets.find((s) => s.name === "session-cases"),
	);
	const enums = must(spec.enums);
	const all = Object.keys(SESSION_RUNS).flatMap((run) =>
		judge(good(run), planOf(run)),
	);

	test("names no fact that neither a run judges nor a committed row holds", () => {
		const held = readFileSync(join(ROOT, "rebuild", spec.file), "utf8")
			.trim()
			.split("\n")
			.map((line) => (JSON.parse(line) as { fact: string }).fact);
		const known = new Set([...all.map((f) => f.fact), ...held]);
		expect(must(enums.fact).filter((f) => !known.has(f))).toEqual([]);
	});

	test("names every fact and stage a declared run judges", () => {
		const missing = (field: string, values: string[]) =>
			[...new Set(values)].filter((v) => !must(enums[field]).includes(v));
		expect(
			missing(
				"fact",
				all.map((f) => f.fact),
			),
		).toEqual([]);
		expect(
			missing(
				"stage",
				all.map((f) => f.stage),
			),
		).toEqual([]);
	});

	test("names the planned kill as a cause", () => {
		expect(enums.cause).toContain(KILLED_CAUSE);
	});
});
