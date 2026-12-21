import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readRegistry } from "../scripts/lib/rebuild-data";
import { APP_PATH } from "../scripts/rebuild/lib/guest-run";
import { faultScript } from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import { ESS_JUDGES } from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	AWAITING,
	CONTROL_FAILS,
	FAMILY_FACTS,
	REAPER_QUIT,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// The reaper's grace across a quit, and an orphan another copy left
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest;
// `_docs/01-architecture.md` → Persistent sessions): an orphan is ended only
// after a grace watched without a gap, a sweep more than three intervals after
// the last restarts the watch, and an orphan whose owner record names another
// copy opens no window.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const RUN = "se-reaper-restart";
const CONTROL = "se-reaper-restart-control";
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run = RUN) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;
const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const holds = (r: SessionCaseRecord, fact: string, run = RUN) =>
	judge(r, planOf(run)).find((f) => f.fact === fact)?.holds;

type Change = (r: SessionCaseRecord) => void;

/** Replace when a watch saw a session end, or say it never ended. */
const endAt =
	(stage: string, label: string, t: number | null): Change =>
	(r) => {
		const w = must(r.watches[stage]);
		w.events = w.events.filter(
			(e) => !new RegExp(`^[\\d.]+ ${label} daemon=0 `).test(e),
		);
		if (t !== null) w.events.push(`${t.toFixed(2)} ${label} daemon=0 client=0`);
	};
const relaunchAt = (r: SessionCaseRecord) => must(r.launches[1]).t;
const first = (plan: SessionPlan) => Math.min(30, plan.interval ?? 0);

describe("the reaper runs", () => {
	test("run the candidate at the scaled interval and grace, with the quit the control shortens", () => {
		for (const [run, control] of [
			[RUN, false],
			[CONTROL, true],
		] as const)
			expect(planOf(run)).toMatchObject({
				family: "reaper",
				start: "candidate",
				control,
				interval: 20,
				grace: 60,
				config: expect.arrayContaining(["window-save-state = never"]),
				relaunches: [{ to: "candidate", end: "quit" }],
			});
		expect(REAPER_QUIT).toEqual({ contract: 45, control: 5 });
		expect(planOf(RUN).panes).toEqual([
			{ label: "o", by: "orphan" },
			{ label: "x", by: "orphan" },
		]);
	});

	test("give the other copy's orphan its owner record, and the control this copy's", () => {
		expect(planOf(RUN).faults).toEqual([{ label: "x", fault: "other-owner" }]);
		expect(planOf(CONTROL).faults).toEqual([
			{ label: "x", fault: "own-owner" },
		]);
	});

	test("have their committed records and no longer await one", () => {
		for (const run of [RUN, CONTROL]) {
			expect([
				run,
				existsSync(join(ROOT, SESSIONS_DIR, `${run}.json`)),
			]).toEqual([run, true]);
			expect(Object.keys(AWAITING)).not.toContain(run);
		}
	});

	test("judge the grace, the restart and the other copy's orphan", () => {
		expect([...(FAMILY_FACTS.reaper ?? [])].sort()).toEqual(
			["long-quit", "not-adopted", "restarted"].sort(),
		);
	});

	test("hold every fact on a record that keeps the contract", () => {
		expect(judge(good(), planOf(RUN)).filter((f) => !f.holds)).toEqual([]);
	});

	test("the control breaks the restart, the quit and the other copy's orphan", () => {
		expect(
			[...(CONTROL_FAILS.reaper ?? [])].map(([s, f]) => `${s}.${f}`).sort(),
		).toEqual(["o.restarted", "run.long-quit", "x.not-adopted"]);
		const facts = judge(good(CONTROL), planOf(CONTROL));
		expect(
			facts
				.filter((f) => !f.holds)
				.map((f) => f.fact)
				.sort(),
		).toEqual(["long-quit", "not-adopted", "restarted"]);
	});
});

describe("each condition of each reaper fact", () => {
	const plan = planOf(RUN);
	const grace = plan.grace ?? 0;
	const interval = plan.interval ?? 0;
	const conditions: [string, string, Change][] = [
		[
			"an end before the grace from the first sweep after the relaunch",
			"restarted",
			(r) => endAt("t2", "o", relaunchAt(r) + first(plan) + grace - 2)(r),
		],
		[
			"an end later than two intervals past the grace",
			"restarted",
			(r) =>
				endAt(
					"t2",
					"o",
					relaunchAt(r) + first(plan) + grace + 2 * interval + 10,
				)(r),
		],
		["no end at all", "restarted", endAt("t2", "o", null)],
		[
			"an end inside the first launch",
			"restarted",
			(r) => endAt("t1", "o", must(r.launches[0]).t + 22)(r),
		],
		[
			"a client on the other copy's orphan",
			"not-adopted",
			(r) => must(r.watches.t1).events.push("30.00 x daemon=1 client=1"),
		],
		[
			"a dead daemon for the other copy's orphan",
			"not-adopted",
			endAt("t1", "x", 25),
		],
		[
			"a quit shorter than planned",
			"long-quit",
			(r) => {
				must(r.launches[1]).t -= 30;
			},
		],
	];
	for (const [why, fact, change] of conditions)
		test(`${fact} fails with ${why}`, () => {
			const r = good();
			expect(holds(r, fact)).toBe(true);
			change(r);
			expect(holds(r, fact)).toBe(false);
		});
});

describe("the check of the reaper runs", () => {
	const files = (run: string, change: Change): CaseFile[] =>
		Object.keys(SESSION_RUNS).map((name) => {
			const r = good(name);
			if (name === run) {
				change(r);
				r.facts = judge(r, planOf(run));
			}
			return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
		});
	const findings = (run: string, change: Change) => {
		const list = files(run, change);
		return caseFindings(list, caseRows(list, []), pins, [], [], {})
			.filter((f) => f.startsWith(`${SESSIONS_DIR}/${run}.json: `))
			.map((f) => f.replace(`${SESSIONS_DIR}/${run}.json: `, ""));
	};

	test("has no finding for records that keep the contract", () => {
		expect(findings(RUN, () => undefined)).toEqual([]);
		expect(findings(CONTROL, () => undefined)).toEqual([]);
	});

	test("needs a cause for a failing fact", () => {
		expect(findings(RUN, endAt("t2", "o", null))).toEqual([
			expect.stringMatching(/^o\.t2\.restarted fails with no cause: /),
		]);
	});

	test("fails a control whose other-copy orphan opens no window", () => {
		expect(
			findings(CONTROL, (r) => {
				const w = must(r.watches.t1);
				w.events = w.events.filter((e) => !/ x daemon=1 client=1$/.test(e));
				must(must(r.looks.t1).sessions?.x).client.count = 0;
			}),
		).toContain("the control does not fail x not-adopted");
	});
});

describe("the own-owner fault", () => {
	test("names this copy and a process that is not running it", () => {
		const text = faultScript("x", "own-owner");
		expect(text).toContain(`"${APP_PATH}"`);
		expect(text).toContain("com.yenchat.yen");
		const r = spawnSync("/bin/sh", ["-n"], { input: text, encoding: "utf8" });
		expect(r.status).toBe(0);
	});
});

describe("the ESS rows the reaper runs judge", () => {
	test("judge the grace row and the other-copy row with the control", () => {
		expect(ESS_JUDGES["ESS-reaper-ends-orphans-after-grace"]).toEqual({
			by: [
				{ run: RUN, facts: ["restarted", "long-quit"] },
				{ run: CONTROL, facts: [] },
			],
		});
		expect(ESS_JUDGES["ESS-orphan-of-other-copy-not-adopted"]).toEqual({
			by: [
				{ run: RUN, facts: ["not-adopted"] },
				{ run: CONTROL, facts: [] },
			],
		});
	});

	test("name every judged fact in the session-case enums", () => {
		const spec = readRegistry(ROOT).sets.find(
			(s) => s.name === "session-cases",
		);
		for (const fact of FAMILY_FACTS.reaper ?? [])
			expect(spec?.enums?.fact).toContain(fact);
		for (const stage of ["t1", "t2"])
			expect(spec?.enums?.stage).toContain(stage);
	});
});
