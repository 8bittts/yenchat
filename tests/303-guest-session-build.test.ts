import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readRegistry } from "../scripts/lib/rebuild-data";
import { BUNDLED_CLI } from "../scripts/rebuild/lib/guest-cli";
import {
	buildUseScript,
	copiesScript,
	faultScript,
	UNNAMED_COPY,
} from "../scripts/rebuild/lib/guest-sessions";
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
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// Each session is listed, attached and ended with the zmx build that created
// it (`_docs/01-architecture.md` → Persistent sessions; ESS-zmx-build-per-session):
// a session 1.313 started, then the candidate installed over 1.313, whose CLI
// runs the digest-named copy the session's record names; and the candidate's
// reaper keeps that copy and deletes a copy no record names.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const RUN = "se-zmx-build";
const CONTROL = "se-zmx-build-control";
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run = RUN) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;
const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const holds = (r: SessionCaseRecord, fact: string, run = RUN) =>
	judge(r, planOf(run)).find((f) => f.fact === fact)?.holds;
const use = (r: SessionCaseRecord) => must(r.builds?.["cli.a"]);
const listing = (r: SessionCaseRecord) => must(r.copies?.t1);

type Change = (r: SessionCaseRecord) => void;

describe("the zmx build runs", () => {
	test("start sessions under 1.313 and install the candidate over it", () => {
		for (const [run, control] of [
			[RUN, false],
			[CONTROL, true],
		] as const)
			expect(planOf(run)).toMatchObject({
				family: "build",
				start: "release",
				control,
				config: expect.arrayContaining(["window-save-state = never"]),
				relaunches: [{ to: "candidate", end: "kill" }],
				panes: [
					{ label: "a", by: "launch" },
					{ label: "k", by: "open" },
				],
			});
	});

	test("plant a copy no record names, and in the control name it and remove the session's copy", () => {
		expect(planOf(RUN).faults).toEqual([{ label: "k", fault: "unnamed-copy" }]);
		expect(planOf(CONTROL).faults).toEqual([
			{ label: "k", fault: "named-copy" },
			{ label: "a", fault: "missing-copy" },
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

	test("judge the list, the attach, the kill and both copies", () => {
		expect([...(FAMILY_FACTS.build ?? [])].sort()).toEqual(
			["attached", "copy-kept", "killed", "listed", "unnamed-deleted"].sort(),
		);
	});

	test("hold every fact on a record that keeps the contract", () => {
		expect(judge(good(), planOf(RUN)).filter((f) => !f.holds)).toEqual([]);
	});

	test("the control breaks every fact", () => {
		expect(
			[...(CONTROL_FAILS.build ?? [])].map(([s, f]) => `${s}.${f}`).sort(),
		).toEqual([
			"a.attached",
			"a.killed",
			"a.listed",
			"run.copy-kept",
			"run.unnamed-deleted",
		]);
		const facts = judge(good(CONTROL), planOf(CONTROL));
		expect(
			facts
				.filter((f) => !f.holds)
				.map((f) => f.fact)
				.sort(),
		).toEqual(["attached", "copy-kept", "killed", "listed", "unnamed-deleted"]);
	});
});

describe("each condition of each build fact", () => {
	const conditions: [string, string, Change][] = [
		[
			"an unreachable row",
			"listed",
			(r) => {
				use(r).listed = "unreachable";
			},
		],
		[
			"a listing that failed",
			"listed",
			(r) => {
				use(r).list_exit = 1;
			},
		],
		[
			"a client of the bundled zmx",
			"attached",
			(r) => {
				use(r).attach_client = "zmx";
			},
		],
		[
			"no client",
			"attached",
			(r) => {
				use(r).attach_client = null;
			},
		],
		[
			"a listing that does not show the session attached",
			"attached",
			(r) => {
				use(r).attached_state = "detached";
			},
		],
		[
			"a session the detach ended",
			"attached",
			(r) => {
				use(r).daemon_after_attach = false;
			},
		],
		[
			"a kill that ran the bundled zmx",
			"killed",
			(r) => {
				use(r).kill_ran = "zmx";
			},
		],
		[
			"a kill that did not say it ended the session",
			"killed",
			(r) => {
				use(r).said_ended = false;
			},
		],
		[
			"a daemon that lived through the kill",
			"killed",
			(r) => {
				use(r).daemon_after_kill = true;
			},
		],
		[
			"a session that recorded no copy",
			"killed",
			(r) => {
				use(r).copy = null;
			},
		],
		[
			"the session's copy deleted",
			"copy-kept",
			(r) => {
				listing(r).names = listing(r).names.filter((n) => n !== use(r).copy);
			},
		],
		[
			"a listing before the relaunch's first sweep",
			"copy-kept",
			(r) => {
				listing(r).t = must(r.launches[1]).t + 5;
			},
		],
		[
			"a session copy with the candidate's own name, which the reaper keeps as current",
			"copy-kept",
			(r) => {
				use(r).same_as_current = true;
			},
		],
		[
			"the planted copy kept",
			"unnamed-deleted",
			(r) => {
				listing(r).names = [...listing(r).names, UNNAMED_COPY].sort();
			},
		],
		[
			"no planted copy",
			"unnamed-deleted",
			(r) => {
				r.faults = [];
			},
		],
		[
			"a listing before the relaunch's first sweep",
			"unnamed-deleted",
			(r) => {
				listing(r).t = must(r.launches[1]).t + 5;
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

describe("the check of the zmx build runs", () => {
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
		expect(
			findings(RUN, (r) => {
				use(r).kill_ran = "zmx";
			}),
		).toEqual([expect.stringMatching(/^a\.cli\.killed fails with no cause: /)]);
	});

	test("needs the build step and the copy listing the plan has", () => {
		expect(
			findings(RUN, (r) => {
				r.builds = {};
			}),
		).toContain("the build steps are not the plan's");
		expect(
			findings(RUN, (r) => {
				r.copies = {};
			}),
		).toContain("the copy listings are not the plan's");
	});

	test("needs the build step taken with the candidate and no app running", () => {
		expect(
			findings(RUN, (r) => {
				use(r).installed_sha256 = pins.release.executable_sha256;
			}),
		).toContain(
			"the build step cli.a was taken with another bundle than the candidate",
		);
		expect(
			findings(RUN, (r) => {
				use(r).running_pid = must(r.launches[0]).pid;
			}),
		).toContain(
			"the build step cli.a ran beside an app where the plan has none",
		);
	});

	test("fails a control whose session's copy was kept", () => {
		expect(
			findings(CONTROL, (r) => {
				listing(r).names = [...listing(r).names, use(r).copy ?? ""].sort();
			}),
		).toContain("the control does not fail run copy-kept");
	});
});

describe("the build scripts", () => {
	const parses = (text: string) =>
		spawnSync("/bin/sh", ["-n"], { input: text, encoding: "utf8" }).status;

	test("run the installed candidate's CLI, attach in a terminal, and trace the kill", () => {
		const text = buildUseScript("a", "cli");
		expect(text).toContain(`"${BUNDLED_CLI}" sessions list --porcelain`);
		expect(text).toContain("/usr/bin/script -q /dev/null");
		expect(text).toContain("SHELLOPTS=xtrace");
		expect(text).toContain("marker=se-build-a");
		expect(parses(text)).toBe(0);
	});

	test("print only the names of the copies", () => {
		const text = copiesScript("t1");
		expect(text).toContain("marker=se-copies-t1");
		expect(parses(text)).toBe(0);
	});

	test("plant the unnamed copy beside the session's copy", () => {
		for (const fault of [
			"unnamed-copy",
			"named-copy",
			"missing-copy",
		] as const) {
			const text = faultScript("k", fault);
			expect(parses(text)).toBe(0);
		}
		expect(faultScript("k", "unnamed-copy")).toContain(UNNAMED_COPY);
		expect(faultScript("k", "named-copy")).toContain(UNNAMED_COPY);
	});
});

describe("the ESS row the zmx build runs judge", () => {
	test("is judged by every build fact with the control", () => {
		expect(ESS_JUDGES["ESS-zmx-build-per-session"]).toEqual({
			by: [
				{
					run: RUN,
					facts: [
						"listed",
						"attached",
						"killed",
						"copy-kept",
						"unnamed-deleted",
					],
				},
				{ run: CONTROL, facts: [] },
			],
		});
	});

	test("names every judged fact and stage in the session-case enums", () => {
		const spec = readRegistry(ROOT).sets.find(
			(s) => s.name === "session-cases",
		);
		for (const fact of FAMILY_FACTS.build ?? [])
			expect(spec?.enums?.fact).toContain(fact);
		for (const stage of ["cli", "t1"])
			expect(spec?.enums?.stage).toContain(stage);
	});
});
