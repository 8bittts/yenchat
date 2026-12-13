import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	appleEventsScript,
	askScript,
	backupRecordsScript,
	collectSessionsScript,
	ENV_PL,
	ephemeralScript,
	FAULTS,
	faultScript,
	historyScript,
	launchSessionsScript,
	openPaneScript,
	PANE_COMMANDS,
	repairScript,
	SCREEN_PL,
	SE_DIR,
	sampleSessionsScript,
	scriptFilesScript,
	sessionHomeScript,
	sessionsRcFragment,
	sessionToolsScript,
	splitFileScript,
	WATCH_PL,
	watchScript,
} from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
	checkCases,
	readCases,
	traits,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	answerInfo,
	answerScreen,
	counterLine,
	environmentOf,
	eventsOf,
	layoutOf,
	paneRecord,
} from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	ADOPTION_LIMIT,
	CAUSES,
	type Cause,
	CONTROL_FAILS,
	counterBreaksAtLooks,
	expectedHistory,
	FAMILY_FACTS,
	FIXTURE_TEXT,
	fixtureRows,
	historyFacts,
	PLANTED_SESSION,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_ROWS,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";
import { PAIR_ROOT, pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// Session contracts and faults in the guest (`_docs/16-rebuild.md`): the rules
// `99-guest-sessions.ts --check` judges the records by. Each rule is proved by
// records that keep the contract except for the one fact the rule guards.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const good = new Map(
	Object.keys(SESSION_RUNS).map((n) => [
		n,
		canonicalJson(simulatedRecord(n, pins)),
	]),
);
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;

type Change = (r: SessionCaseRecord) => void;

/** The good records with one of them changed; its facts are judged again unless the change is to the claim itself. */
function changed(run: string, change: Change, claim = false): CaseFile[] {
	return [...good].map(([name, text]) => {
		const path = `${SESSIONS_DIR}/${name}.json`;
		if (name !== run) return { path, text };
		const r = JSON.parse(text) as SessionCaseRecord;
		change(r);
		if (!claim) r.facts = judge(r, planOf(run));
		return { path, text: canonicalJson(r) };
	});
}

function findings(
	files: CaseFile[],
	causes: Cause[] = [],
	forbid: string[] = [],
): string[] {
	return caseFindings(files, caseRows(files, causes), pins, forbid, causes);
}

/** The findings of one changed record, without its path. */
const broken = (run: string, change: Change, claim = false) =>
	findings(changed(run, change, claim)).map((f) =>
		f.replace(`${SESSIONS_DIR}/${run}.json: `, ""),
	);

const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const look = (r: SessionCaseRecord, stage: string) => must(r.looks[stage]);
const seen = (r: SessionCaseRecord, stage: string, label: string) =>
	must(look(r, stage).sessions[label]);
const answer = (r: SessionCaseRecord, stage: string, label: string) =>
	must(r.answers[stage]?.[label]);
const watch = (r: SessionCaseRecord, stage: string) => must(r.watches[stage]);
const other = "cd".repeat(32);

describe("records that keep the contract", () => {
	test("have no finding", () => {
		expect(findings(changed("", () => undefined))).toEqual([]);
	});

	test("each control fails every fact of its family", () => {
		for (const [family, names] of Object.entries(FAMILY_FACTS)) {
			const fails = CONTROL_FAILS[family as SessionPlan["family"]];
			expect([...new Set(fails.map(([, fact]) => fact))].sort()).toEqual(
				[...names].sort(),
			);
		}
	});
});

describe("which records stand", () => {
	test("a run with no record", () => {
		const files = changed("", () => undefined).filter(
			(f) => !f.path.includes("se-faults-candidate"),
		);
		expect(findings(files)).toContain(
			"se-faults-candidate: 0 committed records, not 1",
		);
	});

	test("a second record of one run", () => {
		const files = changed("", () => undefined);
		const copy = must(files.find((f) => f.path.includes("se-upgrade")));
		const twice = [...files, { ...copy, path: `${SESSIONS_DIR}/again.json` }];
		expect(findings(twice)).toContain("se-upgrade: 2 committed records, not 1");
	});

	test("a record of no declared run", () => {
		expect(
			broken(
				"se-upgrade",
				(r) => {
					r.id = "se-else";
				},
				true,
			),
		).toContain("se-else is not a declared run");
	});

	const standing: [string, Change, string][] = [
		[
			"another kind",
			(r) => {
				r.kind = "other";
			},
			"the record is not an executed session case",
		],
		[
			"evidence that was not executed",
			(r) => {
				r.evidence = "source";
			},
			"the record is not an executed session case",
		],
		[
			"an unfinished run",
			(r) => {
				r.finished = false;
			},
			"the run did not finish or left its clone",
		],
		[
			"a clone left behind",
			(r) => {
				r.cleanup.deleted = false;
			},
			"the run did not finish or left its clone",
		],
		[
			"another plan",
			(r) => {
				r.plan_sha256 = other;
			},
			"the run followed another plan",
		],
		[
			"another release image",
			(r) => {
				r.apps.release.dmg_sha256 = other;
			},
			"not the pinned release",
		],
		[
			"another release version",
			(r) => {
				r.apps.release.version = "1.0.1";
			},
			"not the pinned release",
		],
		[
			"another release executable",
			(r) => {
				r.apps.release.executable_sha256 = other;
			},
			"not the pinned release",
		],
		...(
			["tar_sha256", "manifest_sha256", "commit", "executable_sha256"] as const
		).map((k): [string, Change, string] => [
			`another candidate ${k}`,
			(r) => {
				must(r.apps.candidate)[k] = other;
			},
			"not the pinned candidate",
		]),
		[
			"no candidate in a run that uses one",
			(r) => {
				r.apps.candidate = null;
			},
			"not the pinned candidate",
		],
	];
	for (const [name, change, finding] of standing)
		test(name, () => {
			expect(broken("se-upgrade", change)).toEqual([finding]);
		});

	/** Write the second admitted build's digests for the first's, one field's or all. */
	const ofSecondBuild =
		(
			fields: ("tar_sha256" | "manifest_sha256" | "executable_sha256")[],
		): Change =>
		(r) => {
			const [first, second] = pins.builds;
			let text = JSON.stringify(r);
			for (const f of fields)
				text = text.replaceAll(must(first)[f], must(second)[f]);
			Object.assign(r, JSON.parse(text));
		};
	test("a run of the second admitted build stands", () => {
		const all = ofSecondBuild([
			"tar_sha256",
			"manifest_sha256",
			"executable_sha256",
		]);
		expect(broken("se-upgrade", all)).toEqual([]);
	});
	for (const f of [
		"tar_sha256",
		"manifest_sha256",
		"executable_sha256",
	] as const)
		test(`the second build's ${f} in a run of the first`, () => {
			expect(broken("se-upgrade", ofSecondBuild([f]))).toContain(
				"not the pinned candidate",
			);
		});

	test("a private token", () => {
		const files = changed("se-upgrade", (r) => {
			must(r.panes[0]).nonce_type = "scalar";
			(r as unknown as Record<string, string>).note = "host-of-the-guest";
		});
		expect(findings(files, [], ["host-of-the-guest"]).length).toBe(1);
	});

	test("rows that are not those of the records", () => {
		const files = changed("", () => undefined);
		expect(caseFindings(files, "", pins, [], [])).toEqual([
			"rebuild/rows/session-cases.jsonl is stale",
		]);
	});

	test("a claim the observations do not give", () => {
		const claim: Change = (r) => {
			must(r.facts[0]).holds = false;
		};
		expect(broken("se-upgrade", claim, true)).toContain(
			"the facts are not those of the observations",
		);
	});

	test("an observation the judgment needs is absent", () => {
		const gone: Change = (r) => {
			const { a: _, ...rest } = look(r, "t1").sessions;
			look(r, "t1").sessions = rest;
		};
		expect(broken("se-upgrade", gone, true)).toContain(
			"the record cannot be judged: no session a in look t1",
		);
	});
});

describe("what the plan did", () => {
	const steps: [string, Change, string][] = [
		[
			"other panes",
			(r) => {
				r.panes.reverse();
			},
			"the panes are not the plan's",
		],
		[
			"a nonce a child process could read",
			(r) => {
				must(r.panes[1]).nonce_type = "scalar-export";
			},
			"the nonce of b is scalar-export, not an unexported scalar",
		],
		[
			"two shells with one nonce",
			(r) => {
				must(r.panes[1]).digest = must(r.panes[0]).digest;
			},
			"two panes have one nonce digest",
		],
		[
			"another app launched",
			(r) => {
				must(r.launches[1]).app = "release";
			},
			"the launches are not the plan's",
		],
		[
			"no restore decision",
			(r) => {
				must(r.launches[1]).restored_state = null;
			},
			"launch 2 has no restore decision",
		],
		[
			"the app ended by another method",
			(r) => {
				must(r.ends[0]).ended_by = "kill";
			},
			"end 1 was by kill, not by the planned quit",
		],
		[
			"another method was asked",
			(r) => {
				must(r.ends[0]).method = "kill";
			},
			"the ends are not the plan's",
		],
		[
			"a look is missing",
			(r) => {
				r.looks.extra = look(r, "t2");
			},
			"the looks are not the plan's",
		],
		[
			"the looks are out of order",
			(r) => {
				look(r, "g1").t = look(r, "t0").t;
			},
			"look g1 is not after the look before it",
		],
		[
			"a layout is missing",
			(r) => {
				r.layouts.extra = [];
			},
			"the layouts are not the plan's",
		],
		[
			"a command was not asked",
			(r) => {
				r.commands.pop();
			},
			"the commands are not the plan's",
		],
		[
			"a watch is missing",
			(r) => {
				r.watches.extra = watch(r, "t2");
			},
			"the watches are not the plan's",
		],
		[
			"a watch was declared shorter",
			(r) => {
				watch(r, "t1").seconds = 5;
			},
			"the watches are not the plan's",
		],
		[
			"a watch ran in another mode",
			(r) => {
				watch(r, "t1").mode = "all";
			},
			"the watches are not the plan's",
		],
		[
			"macOS asked a person",
			(r) => {
				r.apple_events.prompts = 1;
			},
			"macOS asked a person about Apple events 1 times",
		],
		[
			"the privacy log shows no request, so no prompt proves nothing",
			(r) => {
				r.apple_events.requests = 0;
			},
			"the privacy log holds no Apple event request",
		],
	];
	for (const [name, change, finding] of steps)
		test(name, () => {
			expect(broken("se-upgrade", change, true)).toContain(finding);
		});

	test("a fault that did not take", () => {
		const change: Change = (r) => {
			must(r.faults[0]).state = "present";
		};
		expect(broken("se-faults-release", change)).toEqual([
			"the faults are not the plan's",
		]);
	});
});

describe("an observation shorter than declared", () => {
	const cut = (r: SessionCaseRecord, stage: string) => {
		const w = watch(r, stage);
		const begin = Number(must(w.events[0]).split(" ")[1]);
		w.events[w.events.length - 1] = `end ${(begin + 20).toFixed(2)}`;
	};
	test("a watch", () => {
		expect(broken("se-upgrade", (r) => cut(r, "t1"))).toContain(
			"watch t1 lasted 20.0 s, not the declared 50 s",
		);
	});
	test("a watch that had to end the app and did not", () => {
		const change: Change = (r) => {
			const w = watch(r, "interrupt");
			w.events = w.events.filter((e) => !e.startsWith("killed"));
		};
		expect(
			broken("se-interrupt-release", change).some((f) =>
				f.startsWith("watch interrupt lasted"),
			),
		).toBe(true);
	});
	test("a watch that saw no session", () => {
		const change: Change = (r) => {
			const w = watch(r, "interrupt");
			w.events = w.events.filter((e) => !e.includes("daemon="));
		};
		expect(
			broken("se-interrupt-control", change).some((f) =>
				f.startsWith("watch interrupt lasted"),
			),
		).toBe(true);
	});
	test("a watch that was not taken", () => {
		const change: Change = (r) => {
			const { t2: _, ...rest } = r.watches;
			r.watches = rest;
		};
		expect(broken("se-upgrade", change)).toEqual([
			"the watches are not the plan's",
		]);
	});
	test("a watch that stopped before every session was back", () => {
		const change: Change = (r) => {
			const w = watch(r, "interrupt");
			w.events = w.events.filter((e) => !/ r2 daemon=1 client=1$/.test(e));
		};
		expect(
			broken("se-interrupt-control", change).some((f) =>
				f.startsWith("watch interrupt lasted"),
			),
		).toBe(true);
	});
});

describe("each result came beside its own bundle", () => {
	const release = pins.release.executable_sha256;
	const places: [string, Change, string][] = [
		[
			"the installed bundle of a look",
			(r) => {
				look(r, "t1").installed_sha256 = release;
			},
			"look t1 was taken with another bundle than the candidate",
		],
		[
			"the running executable of a look",
			(r) => {
				look(r, "t1").app.exe_sha256 = release;
			},
			"look t1 ran another executable than the candidate",
		],
		[
			"the process of a look",
			(r) => {
				look(r, "t1").app.pid = 1;
			},
			"look t1 names another process than launch 2",
		],
		[
			"an app in a look that has none",
			(r) => {
				look(r, "g1").app.alive = true;
			},
			"look g1 found an app where the plan has none",
		],
		[
			"the installed bundle of a command",
			(r) => {
				must(r.commands.find((c) => c.stage === "t1")).installed_sha256 =
					release;
			},
			"command t1.a.info was taken with another bundle than the candidate",
		],
		[
			"the process beside a command",
			(r) => {
				must(r.commands.find((c) => c.stage === "t1")).running_pid = 1;
			},
			"command t1.a.info ran beside another process than launch 2",
		],
		[
			"the installed bundle of a watch",
			(r) => {
				watch(r, "t1").installed_sha256 = release;
			},
			"watch t1 was taken with another bundle than the candidate",
		],
		[
			"the process beside a watch",
			(r) => {
				watch(r, "t1").running_pid = 1;
			},
			"watch t1 ran beside another process than launch 2",
		],
	];
	for (const [name, change, finding] of places)
		test(name, () => {
			expect(broken("se-upgrade", change)).toEqual([finding]);
		});

	test("an app beside a command that the plan asks with none", () => {
		const change: Change = (r) => {
			must(r.commands.find((c) => c.command === "wipe")).running_pid = 1;
		};
		expect(broken("se-relaunch-control", change)).toEqual([
			"command g1.c.wipe ran beside an app where the plan has none",
		]);
	});
});

describe("what needs a cause", () => {
	for (const exit of [126, 127])
		test(`a command that never started (${exit})`, () => {
			const change: Change = (r) => {
				must(r.commands[0]).exit = exit;
			};
			expect(broken("se-contracts-control", change)).toEqual([
				`command open.b.script never started (exit ${exit})`,
			]);
		});

	const conditions: [string, Change, string][] = [
		[
			"a command that failed",
			(r) => {
				must(r.commands[0]).exit = 1;
			},
			"a.split.script fails with no cause: exit 1",
		],
		[
			"a command that answered with no exit status",
			(r) => {
				must(r.commands[0]).exit = null;
			},
			"a.split.script fails with no cause: exit none",
		],
		[
			"a command with no answer",
			(r) => {
				const c = must(r.commands[0]);
				c.asked = "timeout";
				c.exit = null;
			},
			"a.split.script fails with no cause: timeout",
		],
		[
			"an app that was gone in a look",
			(r) => {
				const { app } = look(r, "t1");
				app.alive = false;
				app.exe_sha256 = null;
			},
			"run.t1.app fails with no cause: the app of launch 2 was gone",
		],
		[
			"an app that was gone beside a command",
			(r) => {
				must(r.commands.find((c) => c.stage === "t1")).running_pid = null;
			},
			"a.t1.info-app fails with no cause: the app of launch 2 was gone",
		],
		[
			"an app that ended during a watch",
			(r) => {
				watch(r, "t1").events.splice(-1, 0, "70.00 app 0");
			},
			"run.t1.watch-app fails with no cause: the app of launch 2 ended during the watch",
		],
		[
			"a system crash report",
			(r) => {
				look(r, "t2").crashes.ips = 1;
			},
			"run.t2.crashes fails with no cause: 1 system reports, 0 YEN records",
		],
		[
			"a YEN crash record",
			(r) => {
				look(r, "t2").crashes.yencrash = 2;
			},
			"run.t2.crashes fails with no cause: 0 system reports, 2 YEN records",
		],
		[
			"a fact that fails",
			(r) => {
				answer(r, "t1", "b").screen = { alt: "none", xtversion: "none" };
			},
			"b.t1.xtversion fails with no cause: none",
		],
	];
	for (const [name, change, finding] of conditions)
		test(name, () => {
			expect(broken("se-upgrade", change)).toEqual([finding]);
		});

	test("a control whose app crashed proves nothing", () => {
		const change: Change = (r) => {
			look(r, "t1").crashes.ips = 1;
		};
		expect(broken("se-relaunch-control", change)).toEqual([
			"run.t1.crashes fails with no cause: 1 system reports, 0 YEN records",
		]);
	});

	test("a control command that failed", () => {
		const change: Change = (r) => {
			must(r.commands[0]).exit = 1;
		};
		expect(broken("se-relaunch-control", change)).toEqual([
			"a.split.script fails with no cause: exit 1",
		]);
	});

	test("a lost shell in a run that ended none", () => {
		const change: Change = (r) => {
			const c = must(r.commands.find((x) => x.stage === "t1"));
			c.asked = "no-shell";
			c.exit = null;
		};
		expect(broken("se-upgrade", change)).toEqual([
			"a.t1.info fails with no cause: no-shell",
		]);
	});

	test("a control fact that holds", () => {
		const change: Change = (r) => {
			answer(r, "t1", "c").info = {
				...must(answer(r, "t1", "c").info),
				folder: "work/c",
			};
		};
		expect(broken("se-relaunch-control", change)).toEqual([
			"the control does not fail c working-directory",
		]);
	});
});

describe("the marker 1.313 leaves in its process environment", () => {
	/** What the guest run of 1.313 saw of the pane with an explicit command. */
	const inherited: Change = (r) => {
		Object.assign(must(r.ephemeral), {
			session: PLANTED_SESSION,
			under_zmx: true,
			alive_after_app: true,
		});
	};
	const MARKER = CAUSES.filter((c) => c.id === "inherited-marker");
	const judged = (run: string, change: Change) =>
		findings(changed(run, change), MARKER);
	const fact = "e.gone.ephemeral-command";

	test("is a named cause, and 1.313's result and the candidate's stand with it", () => {
		expect(CAUSES.map((c) => c.id)).toEqual([
			"inherited-marker",
			"counter-tick-at-look",
		]);
		expect(judged("se-contracts-release", inherited)).toEqual([]);
	});

	test("does not excuse the candidate", () => {
		expect(judged("se-contracts-candidate", inherited)).toContain(
			`${SESSIONS_DIR}/se-contracts-candidate.json: ${fact} fails with no cause: session ${PLANTED_SESSION}, socket absent, under the app true, after the app alive`,
		);
	});

	const others: [
		string,
		Partial<NonNullable<SessionCaseRecord["ephemeral"]>>,
	][] = [
		["another session", { session: "22222222-2222-4333-8444-555555555555" }],
		["a socket", { socket: "socket" }],
		["a pane outside the app", { under_app: false }],
		["a pane that ended with the app", { alive_after_app: false }],
		["a pane that was not found", { found: false }],
	];
	for (const [name, over] of others)
		test(`does not cover ${name}`, () => {
			const got = judged("se-contracts-release", (r) => {
				inherited(r);
				Object.assign(must(r.ephemeral), over);
			});
			expect(got.join("\n")).toContain(`${fact} fails with no cause`);
			expect(got.join("\n")).toContain("cause inherited-marker is unused");
		});

	test("is refused once 1.313 no longer shows it", () => {
		expect(
			findings(
				changed("", () => undefined),
				MARKER,
			),
		).toEqual([
			`cause inherited-marker is unused: se-contracts-release ${fact}`,
			`cause inherited-marker is unused: se-contracts-candidate fact.${fact}`,
		]);
	});
});

describe("the counter that the look's signal broke", () => {
	const COMMITTED = JSON.parse(
		readFileSync(join(ROOT, `${SESSIONS_DIR}/se-limit-candidate.json`), "utf8"),
	) as SessionCaseRecord;
	const copy = () => JSON.parse(JSON.stringify(COMMITTED)) as SessionCaseRecord;
	const counter = (r: SessionCaseRecord) => must(r.counters.s10);
	/** Replace the counter's ticks from index `at` with `ticks`, keeping the count of lines. */
	const withTicks = (r: SessionCaseRecord, at: number, ticks: number[]) => {
		const all = counter(r).ticks.split(" ").map(Number);
		all.splice(at, ticks.length, ...ticks);
		counter(r).ticks = all.join(" ");
		return r;
	};
	const breakAt = counter(COMMITTED)
		.ticks.split(" ")
		.map(Number)
		.findIndex((d) => d <= 5);

	test("the committed run: one number written three times within 0.03 s of the last look's signal", () => {
		expect(counter(COMMITTED).breaks).toBe(2);
		expect(
			counter(COMMITTED)
				.ticks.split(" ")
				.slice(breakAt - 1, breakAt + 3),
		).toEqual(["101", "0", "3", "98"]);
		expect(counterBreaksAtLooks(COMMITTED, "s10")).toBeNull();
	});
	test("from the plain-zsh run: the same number three times, ticks of 1 and 18 cs, 0.06 s from the signal, is wider than the cause", () => {
		// The repro wrote 284 at 285.429, 285.441 and 285.624 s; the cause keeps to ticks of at most 5 cs.
		const r = withTicks(copy(), breakAt - 1, [103, 1, 18, 82]);
		expect(counterBreaksAtLooks(r, "s10")).toBe(
			"2 breaks and 1 ticks of at most 5 cs",
		);
	});
	test("refuses the same breaks away from every look", () => {
		const r = withTicks(copy(), breakAt - 1, [101, 100, 100, 100]);
		withTicks(r, 60, [50, 0, 3, 47]);
		expect(counterBreaksAtLooks(r, "s10")).toMatch(
			/^a short tick at [0-9.]+ s is 0\.1 s or more from every look$/,
		);
	});
	test("refuses a series that stopped counting between the looks", () => {
		const r = copy();
		must(must(r.looks.t1).sessions.s10).counter.n = 60;
		expect(counterBreaksAtLooks(r, "s10")).toBe(
			"the count advanced 52 in 124.59 s",
		);
	});
	test("refuses a series with no break, and a skipped number that no short tick shows", () => {
		const none = copy();
		counter(none).breaks = 0;
		expect(counterBreaksAtLooks(none, "s10")).toBe("the series has no break");
		const more = copy();
		counter(more).breaks = 3;
		expect(counterBreaksAtLooks(more, "s10")).toBe(
			"3 breaks and 2 ticks of at most 5 cs",
		);
	});
	test("in the committed records: holds, and is reported as not holding once the breaks move away from the looks", () => {
		const files = readCases(ROOT);
		const real = (fs: CaseFile[]) =>
			caseFindings(fs, caseRows(fs, CAUSES), readPins(ROOT), [], CAUSES);
		expect(real(files)).toEqual([]);
		const moved = files.map((f) => {
			if (!f.path.endsWith("/se-limit-candidate.json")) return f;
			const r = withTicks(
				JSON.parse(f.text) as SessionCaseRecord,
				breakAt - 1,
				[101, 100, 100, 100],
			);
			withTicks(r, 60, [50, 0, 3, 47]);
			return { ...f, text: canonicalJson(r) };
		});
		const got = real(moved);
		expect(got).toContain(
			`${SESSIONS_DIR}/se-limit-candidate.json: s10.t1.counter fails with no cause: 8 at 49.04 s, then 132 at 173.63 s`,
		);
		expect(
			got.filter((f) =>
				f.startsWith("cause counter-tick-at-look does not hold"),
			),
		).toHaveLength(2);
	});
	test("explains only se-limit-candidate's s10, and a refuted entry is reported as such", () => {
		const COUNTER = CAUSES.filter((c) => c.id === "counter-tick-at-look");
		const got = findings(
			changed("", () => undefined),
			COUNTER,
		);
		expect(got).toEqual([
			"cause counter-tick-at-look is unused: se-limit-candidate s10.t1.counter",
			"cause counter-tick-at-look is unused: se-limit-candidate fact.*.t1.counter",
		]);
	});
});

describe("causes", () => {
	const noReply: Change = (r) => {
		answer(r, "t1", "b").screen = { alt: "none", xtversion: "none" };
	};
	const fails = (over: object = {}): Cause => ({
		id: "no-reply",
		text: "A reason.",
		fails: [
			{
				run: "se-upgrade",
				fact: "b.t1.xtversion",
				observed: "none",
				...over,
			},
		],
		differs: [],
	});
	const files = changed("se-upgrade", noReply);

	test("a named failing fact stands", () => {
		expect(findings(files, [fails()])).toEqual([]);
	});

	for (const over of [
		{ run: "se-relaunch-release" },
		{ fact: "a.t1.xtversion" },
		{ observed: "another" },
	])
		test(`a cause that states another ${Object.keys(over)[0]}`, () => {
			const got = findings(files, [fails(over)]);
			expect(got).toContain(
				`${SESSIONS_DIR}/se-upgrade.json: b.t1.xtversion fails with no cause: none`,
			);
			expect(got.some((f) => f.startsWith("cause no-reply is unused"))).toBe(
				true,
			);
		});

	const wider: Change = (r) => {
		must(answer(r, "open", "a").info).rows = 30;
	};
	const differs = (over: object = {}): Cause => ({
		id: "size",
		text: "A reason.",
		fails: [],
		differs: [
			{
				run: "se-contracts-candidate",
				trait: "size.open.a",
				release: "80x24",
				candidate: "80x30",
				...over,
			},
		],
	});
	const sized = changed("se-contracts-candidate", wider);
	const unnamed =
		"se-contracts-candidate: size.open.a differs with no cause: 80x24 in se-contracts-release, 80x30 here";

	test("an unnamed difference", () => {
		expect(findings(sized)).toEqual([unnamed]);
	});
	test("a named difference stands", () => {
		expect(findings(sized, [differs()])).toEqual([]);
	});
	for (const over of [
		{ run: "se-faults-candidate" },
		{ trait: "size.open.b" },
		{ release: "80x25" },
		{ candidate: "80x31" },
	])
		test(`a difference cause that states another ${Object.keys(over)[0]}`, () => {
			const got = findings(sized, [differs(over)]);
			expect(got).toContain(unnamed);
			expect(got.some((f) => f.startsWith("cause size is unused"))).toBe(true);
		});

	test("a cause that names nothing", () => {
		const empty: Cause = { id: "empty", text: "A.", fails: [], differs: [] };
		expect(
			findings(
				changed("", () => undefined),
				[empty],
			),
		).toEqual(["cause empty is unused: it names no result"]);
	});
});

describe("what the two apps are compared by", () => {
	const compared: [string, string, Change][] = [
		[
			"contracts",
			"env.a.TERM",
			(r) => {
				must(r.environment.a).TERM = other;
			},
		],
		[
			"contracts",
			"env.a.NEW_NAME",
			(r) => {
				must(r.environment.a).NEW_NAME = other;
			},
		],
		[
			"contracts",
			"fact.b.open.working-directory",
			(r) => {
				must(answer(r, "open", "b").info).folder = "other";
			},
		],
		[
			"contracts",
			"modes.open",
			(r) => {
				look(r, "open").modes.logs = "755";
			},
		],
		[
			"relaunch",
			"size.t1.a",
			(r) => {
				must(answer(r, "t1", "a").info).rows = 30;
			},
		],
		[
			"relaunch",
			"reply.t0.a",
			(r) => {
				must(answer(r, "t0", "a").screen).alt = "none";
			},
		],
		[
			"relaunch",
			"reply.t0.b",
			(r) => {
				must(answer(r, "t0", "b").screen).xtversion = "none";
			},
		],
		[
			"relaunch",
			"restored.2",
			(r) => {
				must(r.launches[1]).restored_state = false;
			},
		],
		[
			"relaunch",
			"layout.t0",
			(r) => {
				must(r.layouts.t0).pop();
			},
		],
		[
			"relaunch",
			"attached.t1.a",
			(r) => {
				const w = watch(r, "t1");
				w.events = w.events.map((e) =>
					e.replace(/^[\d.]+ a daemon=1 client=1$/, (m) =>
						m.replace(/^[\d.]+/, (must(r.launches[1]).t + 31).toFixed(2)),
					),
				);
			},
		],
		...(["socket", "zmx", "owner", "tty"] as const).map(
			(k): [string, string, Change] => [
				"faults",
				"files.t2.intact",
				(r) => {
					const s = seen(r, "t2", "intact");
					if (k === "socket") s.socket = "absent";
					else s.records[k] = "absent";
				},
			],
		),
		[
			"faults",
			"fact.missing.t1.reattached",
			(r) => {
				seen(r, "t1", "missing").client.under_app = 0;
			},
		],
		[
			"limit",
			"fact.*.t1.daemon",
			(r) => {
				const held = Object.values(look(r, "t1").sessions).find(
					(s) => s.daemon.alive,
				);
				must(held).daemon.alive = false;
			},
		],
	];
	for (const [family, trait, change] of compared)
		test(`${family} ${trait}`, () => {
			const got = findings(changed(`se-${family}-candidate`, change));
			expect(
				got.filter((f) =>
					f.startsWith(`se-${family}-candidate: ${trait} differs`),
				).length,
			).toBe(1);
		});

	test("a session that never came back is told from one that came back early", () => {
		const files = changed("se-relaunch-candidate", (r) => {
			const w = watch(r, "t1");
			w.events = w.events.map((e) =>
				e.replace(/ a daemon=1 client=1$/, " a daemon=1 client=0"),
			);
		});
		expect(findings(files)).toEqual([
			"se-relaunch-candidate: attached.t1.a differs with no cause: before the first sweep in se-relaunch-release, never here",
		]);
	});

	test("the sessions past the limit do not depend on which UUIDs a run drew", () => {
		const a = JSON.parse(must(good.get("se-limit-release")));
		const b = JSON.parse(must(good.get("se-limit-candidate")));
		const plan = planOf("se-limit-release");
		expect(traits(a, plan)).toEqual(traits(b, plan));
	});
});

describe("a tree", () => {
	const temp = mkdtempSync(join(tmpdir(), "yen-241-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));
	const tree = (name: string, files: CaseFile[], rows: string | null) => {
		const root = join(temp, name);
		const put = (path: string, text: string) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		for (const [from, path] of [
			[ROOT, "rebuild/reference.json"],
			[ROOT, "rebuild/captures/reference-artifact-files.jsonl"],
			[PAIR_ROOT, "rebuild/build/candidate/root.json"],
			[PAIR_ROOT, "rebuild/build/candidate/parity-bundle.json"],
			[PAIR_ROOT, "rebuild/build/candidate/signed.json"],
		] as const)
			put(path, readFileSync(join(from, path), "utf8"));
		for (const f of files) put(f.path, f.text);
		if (rows !== null) put(SESSIONS_ROWS, rows);
		return checkCases(root, [], []);
	};
	const files = changed("", () => undefined);

	test("with every record and its rows passes", () => {
		const report = tree("good", files, caseRows(files, []));
		expect(report.errors).toEqual([]);
		expect(report.status).toBe(0);
		expect(report.receipt).toContain("RAN|guest-sessions|records=19 of 19");
	});
	test("with no record fails", () => {
		const report = tree("empty", [], "");
		expect(report.status).toBe(1);
		expect(report.receipt).toContain("FAIL|guest-sessions|records=0 of 19");
	});
	test("with no rows fails", () => {
		expect(tree("no-rows", files, null).errors).toEqual([
			`FAIL ${SESSIONS_ROWS} is stale`,
		]);
	});
});

describe("each condition of each fact", () => {
	const info = (r: SessionCaseRecord, stage: string, label: string) =>
		must(answer(r, stage, label).info);
	const ephemeral = (r: SessionCaseRecord) => must(r.ephemeral);
	const history = (r: SessionCaseRecord) => must(answer(r, "t1", "a").history);
	const series = (r: SessionCaseRecord) => must(r.counters.a);
	const tick = (r: SessionCaseRecord, by: number) => {
		const at = must(seen(r, "g1", "a").counter.n) - series(r).n;
		const ticks = series(r).ticks.split(" ").map(Number);
		ticks[at] = must(ticks[at]) + by;
		ticks[at + 1] = must(ticks[at + 1]) - by;
		series(r).ticks = ticks.join(" ");
	};
	const past = (r: SessionCaseRecord) =>
		must(r.panes.find((p) => !seen(r, "t1", p.label).daemon.alive)).label;
	const events = (
		r: SessionCaseRecord,
		stage: string,
		change: (e: string) => string[],
	) => {
		watch(r, stage).events = watch(r, stage).events.flatMap(change);
	};
	/** Move the end of one session past the limit to a time after the first reopening. */
	const endAt = (r: SessionCaseRecord, seconds: number) => {
		const label = past(r);
		const first = Number(
			must(watch(r, "t1").events.find((e) => e.endsWith("client=1"))).split(
				" ",
			)[0],
		);
		events(r, "t1", (e) =>
			e.endsWith(` ${label} daemon=0 client=0`)
				? [`${(first + seconds).toFixed(2)} ${label} daemon=0 client=0`]
				: [e],
		);
	};

	const conditions: Record<string, [string, string, Change][]> = {
		"se-relaunch-release": [
			[
				"daemon alive",
				"a.t1.daemon",
				(r) => {
					seen(r, "g1", "a").daemon.alive = false;
				},
			],
			[
				"daemon pid",
				"a.t1.daemon",
				(r) => {
					seen(r, "t1", "a").daemon.pid = 1;
				},
			],
			[
				"daemon start",
				"a.t1.daemon",
				(r) => {
					seen(r, "t1", "a").daemon.start = 1;
				},
			],
			[
				"shell alive",
				"a.t1.shell",
				(r) => {
					seen(r, "g1", "a").shell.alive = false;
				},
			],
			[
				"shell pid",
				"a.t1.shell",
				(r) => {
					seen(r, "t1", "a").shell.pid = 1;
				},
			],
			[
				"shell start",
				"a.t1.shell",
				(r) => {
					seen(r, "t1", "a").shell.start = 1;
				},
			],
			[
				"shell parent",
				"a.t1.shell",
				(r) => {
					seen(r, "t1", "a").shell.ppid = 1;
				},
			],
			[
				"shell name",
				"a.t1.shell",
				(r) => {
					seen(r, "t1", "a").shell.name = "sh";
				},
			],
			[
				"trap answered",
				"a.t1.trap",
				(r) => {
					seen(r, "g1", "a").trap.answered = false;
				},
			],
			[
				"trap digest",
				"a.t1.trap",
				(r) => {
					seen(r, "t1", "a").trap.digest = other;
				},
			],
			[
				"trap pid",
				"a.t1.trap",
				(r) => {
					seen(r, "t1", "a").trap.pid = 1;
				},
			],
			[
				"trap order",
				"a.t1.trap",
				(r) => {
					seen(r, "t1", "a").trap.t = seen(r, "g1", "a").trap.t;
				},
			],
			[
				"counter breaks",
				"a.t1.counter",
				(r) => {
					series(r).breaks = 1;
				},
			],
			[
				"counter unread before",
				"a.t1.counter",
				(r) => {
					seen(r, "t0", "a").counter = { n: null, t: null };
				},
			],
			[
				"counter unread after",
				"a.t1.counter",
				(r) => {
					seen(r, "t1", "a").counter = { n: null, t: null };
				},
			],
			[
				"counter did not advance",
				"a.t1.counter",
				(r) => {
					const [from, to] = [seen(r, "t0", "a"), seen(r, "t1", "a")];
					to.counter = { ...from.counter };
					to.t = from.t;
				},
			],
			[
				"counter stopped before the look",
				"a.t1.counter",
				(r) => {
					seen(r, "t1", "a").t += 6;
				},
			],
			[
				"counter line before the series",
				"a.t1.counter",
				(r) => {
					series(r).n += 500;
					seen(r, "t1", "a").counter.n =
						must(seen(r, "t1", "a").counter.n) + 500;
				},
			],
			[
				"counter line past the series",
				"a.t1.counter",
				(r) => {
					series(r).ticks = "100 100";
				},
			],
			[
				"counter time before",
				"a.t1.counter",
				(r) => {
					seen(r, "t0", "a").counter.t = 0.5;
				},
			],
			[
				"counter time after",
				"a.t1.counter",
				(r) => {
					seen(r, "t1", "a").counter.t =
						must(seen(r, "t1", "a").counter.t) - 0.5;
				},
			],
			[
				"counter pause",
				"a.t1.counter",
				(r) => {
					const at = must(seen(r, "g1", "a").counter.n) - series(r).n;
					const ticks = series(r).ticks.split(" ").map(Number);
					// One pause past the bound, made up by the ten lines after it.
					series(r).ticks = ticks
						.map((d, i) =>
							i === at ? 501 : i > at && i <= at + 10 ? d - 40.1 : d,
						)
						.join(" ");
				},
			],
			[
				"counter clock went back",
				"a.t1.counter",
				(r) => {
					tick(r, -101);
				},
			],
			[
				"client with no app",
				"a.t1.client",
				(r) => {
					seen(r, "g1", "a").client.count = 1;
				},
			],
			[
				"client after",
				"a.t1.client",
				(r) => {
					seen(r, "t1", "a").client.under_app = 0;
				},
			],
			[
				"another client than the recorded one",
				"a.t1.client",
				(r) => {
					seen(r, "t1", "a").client.name = "zmx-ffffffffffffffff";
				},
			],
			[
				"no recorded client",
				"a.t1.client",
				(r) => {
					seen(r, "g1", "a").zmx_copy = null;
					seen(r, "t1", "a").client.name = null;
				},
			],
			[
				"pane session",
				"a.t1.pane-id",
				(r) => {
					info(r, "t1", "a").session = info(r, "t1", "b").session;
				},
			],
			[
				"pane surface",
				"a.t1.pane-id",
				(r) => {
					info(r, "t1", "a").surface = info(r, "t1", "b").surface;
				},
			],
			[
				"pane listed",
				"a.t1.pane-id",
				(r) => {
					r.layouts.t1 = must(r.layouts.t1).slice(1);
				},
			],
			[
				"folder after",
				"a.t1.working-directory",
				(r) => {
					info(r, "t1", "a").folder = "other";
				},
			],
			[
				"folder before",
				"a.t1.working-directory",
				(r) => {
					info(r, "t0", "a").folder = "other";
				},
			],
			[
				"scrollback rows",
				"a.t1.scrollback",
				(r) => {
					history(r).short_rows--;
				},
			],
			[
				"scrollback digest",
				"a.t1.scrollback",
				(r) => {
					history(r).short_sha256 = other;
				},
			],
			[
				"no text",
				"a.t1.scrollback",
				(r) => {
					answer(r, "t1", "a").history = null;
				},
			],
			[
				"wrapped with no text",
				"a.t1.wrapped-rows",
				(r) => {
					answer(r, "t1", "a").history = null;
				},
			],
			[
				"wrapped rows",
				"a.t1.wrapped-rows",
				(r) => {
					history(r).wrapped_rows++;
				},
			],
			[
				"wrapped digest",
				"a.t1.wrapped-rows",
				(r) => {
					history(r).wrapped_sha256 = other;
				},
			],
			[
				"wrapped width",
				"a.t1.wrapped-rows",
				(r) => {
					info(r, "t1", "a").cols = 40;
				},
			],
			[
				"xtversion",
				"a.t1.xtversion",
				(r) => {
					must(answer(r, "t1", "a").screen).xtversion = "none";
				},
			],
			[
				"layout changed",
				"run.t1.layout",
				(r) => {
					must(must(r.layouts.t1)[0])[0]?.reverse();
				},
			],
			[
				"layout empty",
				"run.t1.layout",
				(r) => {
					r.layouts.t0 = [];
					r.layouts.t1 = [];
				},
			],
		],
		"se-contracts-release": [
			[
				"login",
				"a.open.login-shell",
				(r) => {
					info(r, "open", "a").login = false;
				},
			],
			[
				"interactive",
				"a.open.login-shell",
				(r) => {
					info(r, "open", "a").interactive = false;
				},
			],
			[
				"dash",
				"a.open.login-shell",
				(r) => {
					info(r, "open", "a").dash = false;
				},
			],
			[
				"launch variable",
				"a.open.environment",
				(r) => {
					must(r.environment.a).YEN_SE_MARK = other;
				},
			],
			[
				"session marker kept",
				"a.open.environment",
				(r) => {
					must(r.environment.a).YEN_PERSISTENT_SESSION = other;
				},
			],
			[
				"client marker kept",
				"a.open.environment",
				(r) => {
					must(r.environment.a).YEN_PERSISTENT_SESSION_ZMX = other;
				},
			],
			[
				"no answer",
				"a.open.own-session",
				(r) => {
					answer(r, "open", "a").info = null;
				},
			],
			[
				"no session",
				"a.open.own-session",
				(r) => {
					info(r, "open", "a").session = null;
					must(r.panes[0]).session = null;
				},
			],
			[
				"the pane's session",
				"a.open.own-session",
				(r) => {
					must(r.panes[0]).session = null;
				},
			],
			[
				"another pane's session",
				"a.open.own-session",
				(r) => {
					const [a, b] = [must(r.panes[0]), must(r.panes[1])];
					[a.session, b.session] = [b.session, a.session];
				},
			],
			[
				"the planted session",
				"a.open.own-session",
				(r) => {
					info(r, "open", "a").session = PLANTED_SESSION;
					info(r, "open", "a").surface = PLANTED_SESSION;
					must(r.panes[0]).session = PLANTED_SESSION;
				},
			],
			[
				"the surface's session",
				"a.open.own-session",
				(r) => {
					info(r, "open", "a").surface = PLANTED_SESSION;
				},
			],
			[
				"marker in the shell",
				"a.open.own-session",
				(r) => {
					info(r, "open", "a").marker = "10";
				},
			],
			[
				"one session for two panes",
				"a.open.own-session",
				(r) => {
					must(r.panes[1]).session = must(r.panes[0]).session;
				},
			],
			[
				"folder",
				"b.open.working-directory",
				(r) => {
					info(r, "open", "b").folder = "work/a";
				},
			],
			[
				"listed",
				"c.open.pane-id",
				(r) => {
					info(r, "open", "c").surface = PLANTED_SESSION;
				},
			],
			[
				"socket",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").socket = "file";
				},
			],
			[
				"owner id",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").owner.id = false;
				},
			],
			[
				"owner path",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").owner.path = false;
				},
			],
			[
				"owner pid",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").owner.pid = 1;
				},
			],
			[
				"client record",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").zmx_copy = null;
					seen(r, "open", "a").daemon.name = null;
				},
			],
			[
				"client build",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").zmx_copy = "zmx-ffffffffffffffff";
				},
			],
			[
				"no tty record",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").tty_path = null;
				},
			],
			[
				"tty record",
				"a.open.records",
				(r) => {
					seen(r, "open", "a").tty_path = "/dev/ttys999";
				},
			],
			[
				"folder modes",
				"a.open.records",
				(r) => {
					look(r, "open").modes.bin = "755";
				},
			],
			[
				"command found",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).found = false;
				},
			],
			[
				"command session",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).session = PLANTED_SESSION;
				},
			],
			[
				"command socket",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).socket = "socket";
				},
			],
			[
				"command under the app",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).under_app = false;
				},
			],
			[
				"command under zmx",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).under_zmx = true;
				},
			],
			[
				"command outlives the app",
				"e.gone.ephemeral-command",
				(r) => {
					ephemeral(r).alive_after_app = true;
				},
			],
			[
				"ended daemon",
				"b.ended.intentional-end",
				(r) => {
					seen(r, "ended", "b").daemon.alive = true;
				},
			],
			[
				"ended shell",
				"b.ended.intentional-end",
				(r) => {
					seen(r, "ended", "b").shell.alive = true;
				},
			],
			[
				"ended socket",
				"b.ended.intentional-end",
				(r) => {
					seen(r, "ended", "b").socket = "socket";
				},
			],
			[
				"client record left",
				"b.swept.records-removed",
				(r) => {
					seen(r, "swept", "b").records.zmx = "file";
				},
			],
			[
				"owner record left",
				"b.swept.records-removed",
				(r) => {
					seen(r, "swept", "b").records.owner = "file";
				},
			],
			[
				"tty record left",
				"b.swept.records-removed",
				(r) => {
					seen(r, "swept", "b").records.tty = "file";
				},
			],
			[
				"live records removed",
				"b.swept.records-removed",
				(r) => {
					seen(r, "swept", "a").records = {
						zmx: "absent",
						owner: "absent",
						tty: "absent",
					};
				},
			],
		],
		"se-faults-release": [
			[
				"an early look counts",
				"unreadable.t2.daemon",
				(r) => {
					seen(r, "g2", "unreadable").daemon.alive = false;
				},
			],
			[
				"missing record reattaches",
				"missing.t1.reattached",
				(r) => {
					seen(r, "t1", "missing").client.under_app = 0;
				},
			],
			[
				"malformed record stays detached",
				"malformed.t1.reattached",
				(r) => {
					seen(r, "t1", "malformed").client.under_app = 1;
				},
			],
			[
				"detached is not ended",
				"malformed.t1.reattached",
				(r) => {
					seen(r, "t1", "malformed").daemon.alive = false;
				},
			],
			[
				"repaired client",
				"unreadable.t2.repaired",
				(r) => {
					seen(r, "t2", "unreadable").client.under_app = 0;
				},
			],
			[
				"repaired daemon",
				"unreadable.t2.repaired",
				(r) => {
					seen(r, "t2", "unreadable").daemon.alive = false;
				},
			],
			[
				"stale socket left",
				"stale.t1.stale-cleared",
				(r) => {
					seen(r, "t1", "stale").socket = "socket";
				},
			],
			[
				"stale daemon",
				"stale.t1.stale-cleared",
				(r) => {
					seen(r, "t1", "stale").daemon.alive = true;
				},
			],
			[
				"the app survives the stale socket",
				"stale.t1.stale-cleared",
				(r) => {
					look(r, "t1").app.alive = false;
				},
			],
		],
		"se-interrupt-release": [
			[
				"client",
				"r1.t1.client",
				(r) => {
					seen(r, "t1", "r1").client.under_app = 0;
				},
			],
			[
				"client of a dead daemon",
				"r1.t1.client",
				(r) => {
					seen(r, "t1", "r1").daemon.alive = false;
				},
			],
			[
				"no kill",
				"run.g2.interrupted",
				(r) => {
					events(r, "interrupt", (e) => (e.startsWith("killed") ? [] : [e]));
				},
			],
			[
				"killed before any",
				"run.g2.interrupted",
				(r) => {
					events(r, "interrupt", (e) => [
						e.replace(/^(killed [\d.]+) \d+/, "$1 0"),
					]);
				},
			],
			[
				"killed after all",
				"run.g2.interrupted",
				(r) => {
					events(r, "interrupt", (e) => [
						e.replace(/^(killed [\d.]+) \d+/, "$1 8"),
					]);
				},
			],
			[
				"still alive",
				"run.g2.interrupted",
				(r) => {
					look(r, "g2").app.alive = true;
				},
			],
		],
		"se-limit-release": [
			[
				"one window",
				"run.t1.split-windows",
				(r) => {
					r.layouts.t0 = [[must(r.layouts.t0).flat(2)]];
				},
			],
			[
				"too few",
				"run.t1.adopted",
				(r) => {
					const label = must(
						r.panes.find((p) => seen(r, "t1", p.label).daemon.alive),
					).label;
					events(r, "t1", (e) =>
						e.endsWith(` ${label} daemon=1 client=1`) ? [] : [e],
					);
				},
			],
			[
				"others than the lowest",
				"run.t1.adopted",
				(r) => {
					const held = must(
						r.panes.find((p) => seen(r, "t1", p.label).daemon.alive),
					).label;
					const label = past(r);
					events(r, "t1", (e) => [
						e.replace(
							` ${held} daemon=1 client=1`,
							` ${label} daemon=1 client=1`,
						),
					]);
				},
			],
			[
				"waits with too few reopened",
				"run.t1.waits",
				(r) => {
					const label = must(
						r.panes.find((p) => seen(r, "t1", p.label).daemon.alive),
					).label;
					events(r, "t1", (e) =>
						e.endsWith(` ${label} daemon=1 client=1`) ? [] : [e],
					);
				},
			],
			[
				"ended before the grace",
				"run.t1.waits",
				(r) => {
					endAt(r, 20);
				},
			],
			[
				"ended long after the grace",
				"run.t1.timed-end",
				(r) => {
					endAt(r, 80);
				},
			],
			[
				"never ended",
				"run.t1.timed-end",
				(r) => {
					const label = past(r);
					events(r, "t1", (e) =>
						e.endsWith(` ${label} daemon=0 client=0`) ? [] : [e],
					);
				},
			],
			[
				"daemon left",
				"run.t1.timed-end",
				(r) => {
					seen(r, "t1", past(r)).daemon.alive = true;
				},
			],
			[
				"socket left",
				"run.t1.timed-end",
				(r) => {
					seen(r, "t1", past(r)).socket = "socket";
				},
			],
		],
	};
	for (const [run, list] of Object.entries(conditions))
		for (const [name, fact, change] of list)
			test(`${run} ${name}`, () => {
				const r = JSON.parse(must(good.get(run))) as SessionCaseRecord;
				const holds = () =>
					judge(r, planOf(run)).find(
						(f) => `${f.session}.${f.stage}.${f.fact}` === fact,
					)?.holds;
				expect(holds()).toBe(true);
				change(r);
				expect(holds()).toBe(false);
			});

	test("a session past the limit that also reopened does not wait", () => {
		const r = JSON.parse(
			must(good.get("se-limit-release")),
		) as SessionCaseRecord;
		const label = past(r);
		const held = must(
			r.panes.find((p) => seen(r, "t1", p.label).daemon.alive),
		).label;
		events(r, "t1", (e) => [
			e.replace(` ${held} daemon=1 client=1`, ` ${label} daemon=1 client=1`),
		]);
		expect(
			judge(r, planOf("se-limit-release")).find((f) => f.fact === "waits")
				?.holds,
		).toBe(false);
	});
});

describe("the order of a recovery", () => {
	const PAIR = ["se-interrupt-release", "se-interrupt-candidate"] as const;
	/** Give the sessions other UUIDs, so that the one at `at` in UUID order comes back first. */
	const firstBack =
		(label: string, at: number): Change =>
		(r) => {
			const w = watch(r, "interrupt");
			const was = w.events.find((e) => / client=1$/.test(e))?.split(" ")[1];
			w.events = w.events.map((e) =>
				/ client=1$/.test(e) ? e.replace(` ${was} `, ` ${label} `) : e,
			);
			const ids = r.panes.map((p) => must(p.session)).sort();
			const mine = ids.splice(at, 1);
			r.panes = r.panes.map((p) => ({
				...p,
				session: p.label === label ? must(mine[0]) : must(ids.shift()),
			}));
		};
	const order = (run: string, change: Change) =>
		findings(changed(run, change)).filter((f) => f.includes("attached."));

	test("the session with the lowest UUID is compared with the lowest of the other run, whatever its label", () => {
		for (const run of PAIR)
			for (const label of ["r1", "r4", "r7"])
				expect(order(run, firstBack(label, 0))).toEqual([]);
	});

	test("an app that brings another session back first differs", () => {
		expect(order(PAIR[1], firstBack("r1", 3))).toEqual([
			`${PAIR[1]}: attached.interrupt.uuid-1 differs with no cause: from the first sweep in ${PAIR[0]}, never here`,
			`${PAIR[1]}: attached.interrupt.uuid-4 differs with no cause: never in ${PAIR[0]}, from the first sweep here`,
		]);
	});
});

describe("the interrupted recovery", () => {
	// With `window-save-state = never` the interrupted launch opens a window of
	// its own, and that session is an orphan of the next launch too. One session
	// past the limit waits by design, so the plan stays below it.
	test.each(["release", "candidate", "upgrade", "control"])(
		"se-interrupt-%s leaves room for the session of the interrupted launch",
		(name) => {
			const plan = planOf(`se-interrupt-${name}`);
			expect(plan.panes.length).toBeGreaterThan(2);
			expect(plan.panes.length + 1).toBeLessThanOrEqual(ADOPTION_LIMIT);
		},
	);
});

describe("the guest scripts", () => {
	const UUID = "ABCDEF01-2222-4333-8444-555555555555";
	const parses = (shell: string, args: string[], text: string) => {
		const r = spawnSync(shell, args, { input: text, encoding: "utf8" });
		expect(r.stderr.replace(/^- syntax OK\n$/, "")).toBe("");
		expect(r.status).toBe(0);
	};
	const scripts: Record<string, string> = {
		tools: sessionToolsScript(["a"], FIXTURE_TEXT),
		home: sessionHomeScript(["window-save-state = never"], { interval: 10 }),
		launch: launchSessionsScript(1, "a", { YEN_SE_MARK: "inherited" }),
		open: openPaneScript("a", true),
		sample: sampleSessionsScript("t0"),
		watch: watchScript("t1", 10, "kill"),
		history: historyScript("a", "t0"),
		collect: collectSessionsScript(),
		files: scriptFilesScript(),
		split: splitFileScript("b", UUID, "right"),
		events: appleEventsScript(),
		backup: backupRecordsScript(),
		repair: repairScript("a"),
		...Object.fromEntries(
			PANE_COMMANDS.map((c) => [`ask ${c}`, askScript("a", c, "t0")]),
		),
		...Object.fromEntries(
			FAULTS.map((f) => [`fault ${f}`, faultScript("a", f)]),
		),
		...Object.fromEntries(
			(["open", "live", "gone"] as const).map((s) => [
				`ephemeral ${s}`,
				ephemeralScript(s, false),
			]),
		),
	};

	test("parse as sh, and the fragment as zsh", () => {
		for (const text of Object.values(scripts)) parses("/bin/sh", ["-n"], text);
		parses("/bin/zsh", ["-n"], sessionsRcFragment());
	});

	// macOS names the daemon's process `-/…/zmx-<hex>`, as for a login shell.
	test("take no process name as an option", () => {
		for (const text of Object.values(scripts))
			expect(text).not.toMatch(/\bbasename (?!-- )/);
		const r = spawnSync(
			"/bin/sh",
			["-c", 'basename -- "-/state/zmx/bin/zmx-a712610bc4cd166f"'],
			{ encoding: "utf8" },
		);
		expect(r.stdout).toBe("zmx-a712610bc4cd166f\n");
	});

	test("the perl programs compile", () => {
		for (const text of [ENV_PL, SCREEN_PL, WATCH_PL])
			parses("/usr/bin/perl", ["-c"], text);
	});

	test("signal no process by name and send no input event", () => {
		for (const text of [...Object.values(scripts), sessionsRcFragment()])
			expect(text).not.toMatch(
				/pkill|killall|keystroke|key code|System Events|pbcopy|pbpaste|tccutil|csrutil|spctl|sudo/,
			);
	});

	test("refuse an argument that could leave its quotes", () => {
		const bad = 'a"; x';
		for (const make of [
			() => sessionToolsScript([bad], "x"),
			() => sessionToolsScript(["a"], "x\u0007"),
			() => sessionHomeScript(["x = 'y'"], {}),
			() => sessionHomeScript([], { interval: 0 }),
			() => launchSessionsScript(1, bad),
			() => launchSessionsScript(0, null),
			() => launchSessionsScript(1, null, { A: "$(x)" }),
			() => openPaneScript(bad, true),
			() => askScript(bad, "info", "t0"),
			() => askScript("a", "other" as "info", "t0"),
			() => askScript("a", "info", bad),
			() => askScript("a", "cd", "t0", bad),
			() => sampleSessionsScript(bad),
			() => faultScript(bad, "aged-records"),
			() => faultScript("a", "other" as "aged-records"),
			() => watchScript(bad, 1, "watch"),
			() => watchScript("a", 901, "watch"),
			() => watchScript("a", 1, "watch", 0),
			() => historyScript(bad, "t0"),
			() => historyScript("a", bad),
			() => splitFileScript(bad, UUID, "right"),
			() => splitFileScript("b", bad, "right"),
			() => splitFileScript("b", UUID, "up" as "right"),
			() => repairScript(bad),
			() => sessionsRcFragment("/x y"),
		])
			expect(make).toThrow(/^unsafe /);
	});

	test("the environment program keeps names and digests, never a value or a private name", () => {
		const run = (home: string, tmp: string) =>
			spawnSync("/usr/bin/perl", ["-e", ENV_PL], {
				encoding: "utf8",
				env: {
					HOME: home,
					TMPDIR: tmp,
					PLACE: `${home}/x:${tmp}y`,
					SSH_CONNECTION: "one two",
					NODE_ENV: "test",
				},
			}).stdout;
		const one = environmentOf(run("/Users/dev/one", "/tmp/one/"));
		expect(one).toEqual(environmentOf(run("/Users/dev/two", "/tmp/two/")));
		expect(one.SSH_CONNECTION).toBe("-");
		expect(one.PLACE).toMatch(/^[0-9a-f]{64}$/);
		expect(run("/Users/dev/one", "/tmp/one/")).not.toContain("/Users");
	});
});

describe("what may enter a record", () => {
	const kv = (o: Record<string, string>) => new Map(Object.entries(o));
	const UUID = "ABCDEF01-2222-4333-8444-555555555555";

	test("a pane with no prompt stops the run", () => {
		expect(() => paneRecord("a", kv({ pane_found: "no" }))).toThrow(
			"the pane a reached no prompt",
		);
	});

	test("a folder outside the run's own is only named as other", () => {
		const at = (pwd: string) =>
			answerInfo(kv({ asked: "yes", out_pwd: pwd, out_size: "24 80" }))?.folder;
		expect(at(`${SE_DIR}/work/a`)).toBe("work/a");
		expect(at("/Users/dev/private")).toBe("other");
		expect(at(`${SE_DIR}/work/a/private`)).toBe("other");
	});

	test("an unanswered question is no answer", () => {
		expect(answerInfo(kv({ asked: "timeout" }))).toBeNull();
		expect(answerScreen(kv({ asked: "timeout" }))).toBeNull();
	});

	test("a reply that is not the query's is not kept", () => {
		const hex = Buffer.from("private").toString("hex");
		expect(
			answerScreen(kv({ asked: "yes", out_alt: hex, out_xtversion: hex })),
		).toEqual({ alt: "unmatched", xtversion: "unmatched" });
	});

	test("a watch that printed another line, or did not begin or end, stops the run", () => {
		const watchOf = (...lines: string[]) =>
			eventsOf(
				kv({
					w_count: String(lines.length),
					...Object.fromEntries(lines.map((l, i) => [`w_${i + 1}`, l])),
				}),
			);
		const good_ = ["begin 1.00", "1.00 app 1", "end 2.00"];
		expect(watchOf(...good_)).toEqual(good_);
		expect(() => watchOf("begin 1.00", "private", "end 2.00")).toThrow();
		expect(() => watchOf("1.00 app 1", "end 2.00")).toThrow();
		expect(() => watchOf("begin 1.00", "1.00 app 1")).toThrow();
	});

	test("a layout holds pane ids only", () => {
		expect(
			layoutOf(kv({ line_1: `tab ${UUID} private tab ${PLANTED_SESSION}` })),
		).toEqual([[[UUID], [PLANTED_SESSION]]]);
		expect(layoutOf(kv({ line_1: `tab ${UUID}` }), [UUID])).toEqual([]);
	});

	test("a counter that restarts has a break, and an empty one is broken", () => {
		expect(counterLine("1 101.00\n2 102.00\n3 103.50\n", 100)).toEqual({
			n: 1,
			t: 1,
			ticks: "100 150",
			breaks: 0,
		});
		expect(counterLine("5 101.00\n1 102.00\n", 100).breaks).toBe(1);
		expect(counterLine("", 100).breaks).toBe(1);
	});

	test("the text between the marks is the fixture at the pane's width, whatever is around it", () => {
		for (const cols of [40, 80, 133]) {
			const text = [
				"private",
				"YEN-SE-BEGIN",
				...fixtureRows(cols),
				"YEN-SE-END",
				"private",
			].join("\n");
			expect(historyFacts(text)).toEqual(expectedHistory(cols));
			expect(historyFacts(text.replace("short 050\n", ""))).not.toEqual(
				expectedHistory(cols),
			);
		}
		expect(historyFacts("YEN-SE-BEGIN\nshort 001")).toBeNull();
		expect(historyFacts("short 001\nYEN-SE-END")).toBeNull();
	});
});
