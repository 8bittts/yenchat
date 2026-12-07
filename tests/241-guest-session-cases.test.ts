import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	type CaseFile,
	caseFindings,
	caseRows,
	traits,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	type Cause,
	CONTROL_FAILS,
	FAMILY_FACTS,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";
import { simulatedRecord } from "./fixtures/session-case-sim";

// Session contracts and faults in the guest (`_docs/16-rebuild.md`): the rules
// `99-guest-sessions.ts --check` judges the records by. Each rule is proved by
// records that keep the contract except for the one fact the rule guards.

const ROOT = join(import.meta.dir, "..");
const pins = readPins(ROOT);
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

	test("the sessions past the limit do not depend on which UUIDs a run drew", () => {
		const a = JSON.parse(must(good.get("se-limit-release")));
		const b = JSON.parse(must(good.get("se-limit-candidate")));
		const plan = planOf("se-limit-release");
		expect(traits(a, plan)).toEqual(traits(b, plan));
	});
});
