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
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	appleEventsScript,
	askScript,
	backupRecordsScript,
	collectSessionsScript,
	ENV_PL,
	endedScript,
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
	usesCandidate,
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
import {
	type Change,
	type Edit,
	edit,
	missedEdits,
	must,
	planOf,
} from "./fixtures/session-case-edit";
import { simulatedRecord } from "./fixtures/session-case-sim";
import { copyPins, putPins } from "./fixtures/signed-copy";

// Session contracts and faults in the guest (`_docs/16-rebuild.md`): the rules
// `99-guest-sessions.ts --check` judges the records by. Each rule is proved by
// records that keep the contract except for the one fact the rule guards.

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const good = new Map(
	Object.keys(SESSION_RUNS).map((n) => [
		n,
		canonicalJson(simulatedRecord(n, pins)),
	]),
);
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

const look = (r: SessionCaseRecord, stage: string) => must(r.looks[stage]);
const seen = (r: SessionCaseRecord, stage: string, label: string) =>
	must(look(r, stage).sessions[label]);
const answer = (r: SessionCaseRecord, stage: string, label: string) =>
	must(r.answers[stage]?.[label]);
const watch = (r: SessionCaseRecord, stage: string) => must(r.watches[stage]);
const other = "cd".repeat(32);
/** What a pane answers to XTVERSION for an engine version. */
const versionReply = (version: string) =>
	Buffer.from(`\x1bP>|yen ${version}\x1b\\`).toString("hex");

/** The findings of each change alone, by the change's name. */
const judgedEach = (run: string, rows: [Edit, string][]) =>
	rows.map(([change]) => [change[0], broken(run, (r) => edit(r, change))]);
const expectedEach = (rows: [Edit, string][]) =>
	rows.map(([change, finding]) => [change[0], [finding]]);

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
		const copy = must(files.find((f) => f.path.includes("se-upgrade-killone")));
		const twice = [...files, { ...copy, path: `${SESSIONS_DIR}/again.json` }];
		expect(findings(twice)).toContain(
			"se-upgrade-killone: 2 committed records, not 1",
		);
	});

	test("a record of no declared run", () => {
		expect(
			broken(
				"se-upgrade-killone",
				(r) => {
					r.id = "se-else";
				},
				true,
			),
		).toContain("se-else is not a declared run");
	});

	const standing: [Edit, string][] = [
		[["kind", "other"], "the record is not an executed session case"],
		[["evidence", "source"], "the record is not an executed session case"],
		[["finished", false], "the run did not finish or left its clone"],
		[["cleanup.deleted", false], "the run did not finish or left its clone"],
		[["plan_sha256", other], "the run followed another plan"],
		[["apps.release.dmg_sha256", other], "not the pinned release"],
		[["apps.release.executable_sha256", other], "not the pinned release"],
		[
			[
				"another release, its replies too",
				(r: SessionCaseRecord) => {
					r.apps.release.version = "1.312";
					for (const pane of ["t0", "t2"].flatMap((t) =>
						Object.values(r.answers[t] ?? {}),
					))
						if (pane.screen) pane.screen.xtversion = versionReply("1.0.312");
				},
			],
			"not the pinned release",
		],
		[["apps.candidate.tar_sha256", other], "not the pinned candidate"],
		[["apps.candidate.manifest_sha256", other], "not the pinned candidate"],
		[["apps.candidate.commit", other], "not the pinned candidate"],
		[["apps.candidate.executable_sha256", other], "not the pinned candidate"],
	];
	test("a record of another kind, plan, app or state does not", () => {
		expect(judgedEach("se-upgrade-killone", standing)).toEqual(
			expectedEach(standing),
		);
	});

	test("a record that names no candidate does not", () => {
		const unnamed: Change = (r) => {
			r.apps.candidate = null;
		};
		expect(broken("se-upgrade-killone", unnamed)).toEqual([
			"not the pinned candidate",
			// Nor can its replies be of the candidate's version.
			...["b", "c", "d"].map((label) =>
				expect.stringMatching(
					`^${label}\\.t1\\.xtversion fails with no cause: `,
				),
			),
		]);
	});

	for (const f of [
		"tar_sha256",
		"manifest_sha256",
		"executable_sha256",
	] as const)
		test(`another archive's ${f}`, () => {
			const other = (r: SessionCaseRecord) =>
				Object.assign(
					r,
					JSON.parse(
						JSON.stringify(r).replaceAll(pins.candidate[f], "d".repeat(64)),
					),
				);
			expect(broken("se-upgrade-killone", other)).toContain(
				"not the pinned candidate",
			);
		});

	test("a private token", () => {
		const files = changed("se-upgrade-killone", (r) => {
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
			const first = must(r.facts[0]);
			first.holds = !first.holds;
		};
		expect(broken("se-upgrade-killone", claim, true)).toContain(
			"the facts are not those of the observations",
		);
	});

	test("an observation the judgment needs is absent", () => {
		const gone: Change = (r) => {
			const { a: _, ...rest } = look(r, "t1").sessions;
			look(r, "t1").sessions = rest;
		};
		expect(broken("se-upgrade-killone", gone, true)).toContain(
			"the record cannot be judged: no session a in look t1",
		);
	});
});
describe("what the plan did", () => {
	const steps: [Edit, string][] = [
		[
			["the panes", (r: SessionCaseRecord) => r.panes.reverse()],
			"the panes are not the plan's",
		],
		[
			["panes.1.nonce_type", "scalar-export"],
			"the nonce of b is scalar-export, not an unexported scalar",
		],
		[
			[
				"two shells with one nonce",
				(r: SessionCaseRecord) => {
					must(r.panes[1]).digest = must(r.panes[0]).digest;
				},
			],
			"two panes have one nonce digest",
		],
		[["launches.1.app", "release"], "the launches are not the plan's"],
		[["launches.1.restored_state", null], "launch 2 has no restore decision"],
		[["ends.0.ended_by", "kill"], "end 1 was by kill, not by the planned quit"],
		[["ends.0.method", "kill"], "the ends are not the plan's"],
		[
			[
				"another look",
				(r: SessionCaseRecord) => {
					r.looks.extra = look(r, "t1");
				},
			],
			"the looks are not the plan's",
		],
		[
			[
				"the looks out of order",
				(r: SessionCaseRecord) => {
					look(r, "g1").t = look(r, "t0").t;
				},
			],
			"look g1 is not after the look before it",
		],
		[
			[
				"another layout",
				(r: SessionCaseRecord) => {
					r.layouts.extra = [];
				},
			],
			"the layouts are not the plan's",
		],
		[
			["a command not asked", (r: SessionCaseRecord) => r.commands.pop()],
			"the commands are not the plan's",
		],
		[
			[
				"another watch",
				(r: SessionCaseRecord) => {
					r.watches.extra = watch(r, "t1");
				},
			],
			"the watches are not the plan's",
		],
		[["watches.t1.seconds", 5], "the watches are not the plan's"],
		[["watches.t1.mode", "all"], "the watches are not the plan's"],
		[
			["apple_events.prompts", 1],
			"macOS asked a person about Apple events 1 times",
		],
		[
			["apple_events.requests", 0],
			"the privacy log holds no Apple event request",
		],
	];
	test("each step that is not the plan's is a finding", () => {
		for (const [change, finding] of steps)
			expect(
				broken("se-upgrade-killone", (r) => edit(r, change), true),
			).toContain(finding);
	});

	test("a fault that did not take", () => {
		const change: Change = (r) => {
			must(r.faults[0]).state = "present";
		};
		expect(broken("se-faults-candidate", change)).toEqual([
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
		expect(broken("se-upgrade-killone", (r) => cut(r, "t1"))).toContain(
			"watch t1 lasted 20.0 s, not the declared 50 s",
		);
	});
	test("a watch that had to end the app and did not", () => {
		const change: Change = (r) => {
			const w = watch(r, "interrupt");
			w.events = w.events.filter((e) => !e.startsWith("killed"));
		};
		expect(
			broken("se-interrupt-candidate", change).some((f) =>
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
			const { t1: _, ...rest } = r.watches;
			r.watches = rest;
		};
		expect(broken("se-upgrade-killone", change)).toEqual([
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
	const inT1 = (over: object) => (r: SessionCaseRecord) => {
		Object.assign(must(r.commands.find((c) => c.stage === "t1")), over);
	};
	const places: [Edit, string][] = [
		[
			["looks.t1.installed_sha256", release],
			"look t1 was taken with another bundle than the candidate",
		],
		[
			["looks.t1.app.exe_sha256", release],
			"look t1 ran another executable than the candidate",
		],
		[["looks.t1.app.pid", 1], "look t1 names another process than launch 2"],
		[
			["looks.g1.app.alive", true],
			"look g1 found an app where the plan has none",
		],
		[
			["the bundle of a command", inT1({ installed_sha256: release })],
			"command t1.b.info was taken with another bundle than the candidate",
		],
		[
			["the process beside a command", inT1({ running_pid: 1 })],
			"command t1.b.info ran beside another process than launch 2",
		],
		[
			["watches.t1.installed_sha256", release],
			"watch t1 was taken with another bundle than the candidate",
		],
		[
			["watches.t1.running_pid", 1],
			"watch t1 ran beside another process than launch 2",
		],
	];
	test("another bundle or process is a finding", () => {
		expect(judgedEach("se-upgrade-killone", places)).toEqual(
			expectedEach(places),
		);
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
	test("a command that never started", () => {
		const never = [126, 127].map((exit): [Edit, string] => [
			["commands.0.exit", exit],
			`command open.b.script never started (exit ${exit})`,
		]);
		expect(judgedEach("se-contracts-control", never)).toEqual(
			expectedEach(never),
		);
	});

	const conditions: [Edit, string][] = [
		[["commands.0.exit", 1], "a.split.script fails with no cause: exit 1"],
		[
			["commands.0.exit", null],
			"a.split.script fails with no cause: exit none",
		],
		[
			[
				"a command with no answer",
				(r: SessionCaseRecord) =>
					Object.assign(must(r.commands[0]), { asked: "timeout", exit: null }),
			],
			"a.split.script fails with no cause: timeout",
		],
		[
			[
				"an app that was gone in a look",
				(r: SessionCaseRecord) =>
					Object.assign(look(r, "t1").app, { alive: false, exe_sha256: null }),
			],
			"run.t1.app fails with no cause: the app of launch 2 was gone",
		],
		[
			[
				"an app that was gone beside a command",
				(r: SessionCaseRecord) => {
					must(r.commands.find((c) => c.stage === "t1")).running_pid = null;
				},
			],
			"b.t1.info-app fails with no cause: the app of launch 2 was gone",
		],
		[
			[
				"an app that ended during a watch",
				(r: SessionCaseRecord) =>
					watch(r, "t1").events.splice(-1, 0, "70.00 app 0"),
			],
			"run.t1.watch-app fails with no cause: the app of launch 2 ended during the watch",
		],
		[
			["looks.g1.crashes.ips", 1],
			"run.g1.crashes fails with no cause: 1 system reports, 0 YEN records",
		],
		[
			["looks.g1.crashes.yencrash", 2],
			"run.g1.crashes fails with no cause: 0 system reports, 2 YEN records",
		],
		[
			["answers.t1.b.screen.xtversion", "none"],
			"b.t1.xtversion fails with no cause: none",
		],
	];
	test("a failed command, a gone app, a crash or a failing fact", () => {
		expect(judgedEach("se-upgrade-killone", conditions)).toEqual(
			expectedEach(conditions),
		);
	});

	test("a counter that broke", () => {
		const change: Change = (r) => {
			must(r.counters.b).breaks = 1;
		};
		expect(broken("se-upgrade-killone", change)).toEqual([
			expect.stringMatching(/^b\.t1\.counter fails with no cause: /),
		]);
	});

	test("a control whose app crashed proves nothing", () => {
		const change: Change = (r) => {
			look(r, "t1").crashes.ips = 1;
		};
		expect(broken("se-relaunch-control", change)).toEqual([
			"run.t1.crashes fails with no cause: 1 system reports, 0 YEN records",
		]);
	});

	test("an XTVERSION reply that is not the running app's version", () => {
		// 2.000 answers with the engine's three-part form, 2.0.0.
		const answers =
			(version: string): Change =>
			(r) => {
				for (const pane of Object.values(r.answers).flatMap(Object.values))
					if (pane.screen) pane.screen.xtversion = versionReply(version);
			};
		expect(broken("se-relaunch-candidate", answers("2.0.0"))).toEqual([]);
		const wrong = broken("se-relaunch-candidate", answers("1.0.313"));
		expect(wrong.length).toBeGreaterThan(0);
		expect(wrong.some((f) => f.includes(".t1.xtversion"))).toBe(true);
		expect(wrong.some((f) => f.includes(".t0.reply: "))).toBe(true);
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
		expect(broken("se-upgrade-killone", change)).toEqual([
			"b.t1.info fails with no cause: no-shell",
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

describe("2.000's own rules", () => {
	const SET = "1b5b3f313034393b312479";
	const variable = (name: string, value: string | null): Edit => [
		`${name} ${value}`,
		(r: SessionCaseRecord) => {
			const env = must(r.environment.a);
			if (value === null) delete env[name];
			else env[name] = sha256(value);
		},
	];
	const BUNDLE = "/Applications/YEN.app/Contents";
	const variables: [Edit, string][] = [
		// Names a pane must not have: the retired IDE and welcome page, the app's own markers, and any other new one.
		...["YEN_IDE_LAST_STATUS", "YEN_WELCOME_SHOWN", "YEN_X", "ZMX_X"].map(
			(name): [Edit, string] => [
				variable(name, "0"),
				`a.open.variables: has ${name}`,
			],
		),
		[
			variable("ZMX_NO_DETACH_KEY", null),
			"a.open.variables: ZMX_NO_DETACH_KEY is absent, not 1",
		],
		[
			variable("ZMX_NO_DETACH_KEY", "0"),
			"a.open.variables: ZMX_NO_DETACH_KEY is another value, not 1",
		],
		...["YEN_VERSION", "TERM_PROGRAM_VERSION"].map((name): [Edit, string] => [
			variable(name, "1.312"),
			`a.open.variables: ${name} is another value, not 2.000`,
		]),
		[
			variable("YEN_BIN_DIR", `${BUNDLE}/MacOS`),
			`a.open.variables: YEN_BIN_DIR is another value, not ${BUNDLE}/Resources/bin`,
		],
		[
			variable("YEN_RESOURCES_DIR", "/Applications/Other.app"),
			`a.open.variables: YEN_RESOURCES_DIR is another value, not ${BUNDLE}/Resources/yen`,
		],
		[
			variable("TERMINFO", "/usr/share/terminfo"),
			`a.open.variables: TERMINFO is another value, not ${BUNDLE}/Resources/terminfo`,
		],
		[
			variable("YEN_SHELL_FEATURES", "cursor:blink,path,title"),
			"a.open.variables: YEN_SHELL_FEATURES is another value, not path,title",
		],
		[variable("PATH", null), "a.open.variables: PATH is absent"],
	];
	test("the variables of a pane", () => {
		expect(judgedEach("se-contracts-candidate", variables)).toEqual(
			expectedEach(variables),
		);
	});

	test("the version is the one of the record's own candidate", () => {
		const named =
			(version: string): Change =>
			(r) => {
				for (const env of Object.values(r.environment)) {
					env.YEN_VERSION = sha256(version);
					env.TERM_PROGRAM_VERSION = sha256(version);
				}
			};
		expect(broken("se-contracts-candidate", named("2.000"))).toEqual([]);
		expect(broken("se-contracts-candidate", named("1.313"))).toHaveLength(6);
	});

	const relaunched: [Edit, string][] = [
		[["answers.t1.b.info.rows", 30], "b.t1.grid: 80x24, then 80x30"],
		[["answers.t0.b.info.cols", 90], "b.t1.grid: 90x24, then 80x24"],
		[["answers.t1.b.info", null], "b.t1.grid: 80x24, then no answer"],
		[
			["launches.1.restored_state", false],
			"run.t1.restored: launch 2 did not restore the windows",
		],
		[
			["launches.0.restored_state", true],
			"run.t0.restored: launch 1 restored windows of no earlier launch",
		],
		[
			["looks.g1.sessions.b.records.tty", "absent"],
			"b.g1.files: socket socket, records file file absent",
		],
		[
			["looks.t1.sessions.b.socket", "absent"],
			"b.t1.files: socket absent, records file file file",
		],
		[
			["answers.t0.b.screen.xtversion", versionReply("1.0.312")],
			`b.t0.reply: alternate screen ${SET}, version ${versionReply("1.0.312")}`,
		],
		[
			["answers.t1.b.screen.alt", "none"],
			"b.t1.reply: alternate screen none, version its own",
		],
		[
			[
				"a session only the sweep brought back",
				(r: SessionCaseRecord) => {
					const w = watch(r, "t1");
					const seenAt = must(r.launches[1]).t + 31;
					const mine = (e: string) => / b daemon=1 client=[1-9]/.test(e);
					w.events = w.events.map((e) =>
						mine(e) ? e.replace(/^[\d.]+/, seenAt.toFixed(2)) : e,
					);
				},
			],
			"b.t1.first-client: from the first sweep, not by the window restore",
		],
	];
	for (const run of ["se-relaunch-candidate", "se-upgrade-killone"])
		test(`what ${run} must keep over a relaunch`, () => {
			for (const [change, finding] of relaunched)
				expect([
					change[0],
					broken(run, (r) => edit(r, change)).includes(finding),
				]).toEqual([change[0], true]);
		});

	test("the files of a repaired session, and of one an interrupted recovery left", () => {
		const gone: Change = (r) => {
			look(r, "t2").sessions.missing = {
				...seen(r, "t2", "missing"),
				records: { zmx: "file", owner: "absent", tty: "file" },
			};
		};
		expect(broken("se-faults-candidate", gone)).toEqual([
			"missing.t2.files: socket socket, records file absent file",
		]);
		const lost: Change = (r) => {
			seen(r, "g2", "r2").records.tty = "absent";
		};
		expect(broken("se-interrupt-candidate", lost)).toEqual([
			"r2.g2.files: socket socket, records file file absent",
		]);
	});

	/** The part of a control's record each rule reads, taken from the run that keeps the contract. */
	const healed: [string, string, Change][] = [
		[
			"se-contracts-control",
			"variables",
			(r) => {
				r.environment = from("se-contracts-candidate").environment;
				const version = sha256(r.apps.release.version);
				for (const env of Object.values(r.environment))
					Object.assign(env, {
						TERM_PROGRAM_VERSION: version,
						YEN_VERSION: version,
					});
			},
		],
		[
			"se-relaunch-control",
			"grid",
			(r) => {
				for (const stage of ["t0", "t1"])
					for (const a of Object.values(must(r.answers[stage])))
						a.info = {
							...must(from("se-relaunch-candidate").answers.t0?.a?.info),
							...a.info,
							cols: 80,
							rows: 24,
						};
			},
		],
		[
			"se-relaunch-control",
			"restored",
			(r) => {
				must(r.launches[1]).restored_state = true;
			},
		],
		[
			"se-relaunch-control",
			"files",
			(r) => {
				for (const l of Object.values(r.looks))
					for (const s of Object.values(l.sessions)) {
						s.socket = "socket";
						s.records = { zmx: "file", owner: "file", tty: "file" };
					}
			},
		],
		[
			"se-relaunch-control",
			"reply",
			(r) => {
				for (const answers of Object.values(r.answers))
					for (const a of Object.values(answers))
						a.screen = { alt: SET, xtversion: versionReply("1.0.313") };
			},
		],
		[
			"se-relaunch-control",
			"first-client",
			(r) => {
				r.watches.t1 = {
					...watch(r, "t1"),
					events: watch(r, "t1").events.flatMap((e) =>
						/ (daemon|client)=/.test(e) ? [] : [e],
					),
				};
				const at = (must(r.launches[1]).t + 2).toFixed(2);
				watch(r, "t1").events.splice(
					1,
					0,
					...["a", "b", "c", "d"].map((l) => `${at} ${l} daemon=1 client=1`),
				);
			},
		],
	];
	const from = (run: string) =>
		JSON.parse(must(good.get(run))) as SessionCaseRecord;
	test("a control that keeps one of them proves nothing", () => {
		for (const [control, rule, change] of healed)
			expect([rule, broken(control, change)]).toEqual([
				rule,
				expect.arrayContaining([`the control does not fail the rule ${rule}`]),
			]);
	});

	test("no run but a control tests 1.313 alone", () => {
		const alone = Object.entries(SESSION_RUNS)
			.filter(([, p]) => !p.control && !usesCandidate(p))
			.map(([name]) => name);
		expect(alone).toEqual([]);
	});
});

test("a pane with an explicit command that takes the launch's session is a finding", () => {
	const inherited: Change = (r) => {
		Object.assign(must(r.ephemeral), {
			session: PLANTED_SESSION,
			under_zmx: true,
			alive_after_app: true,
		});
	};
	expect(
		findings(changed("se-contracts-candidate", inherited), CAUSES),
	).toContain(
		`${SESSIONS_DIR}/se-contracts-candidate.json: e.gone.ephemeral-command fails with no cause: session ${PLANTED_SESSION}, socket absent, under the app true, after the app alive`,
	);
});

describe("causes", () => {
	const noReply: Change = (r) => {
		must(answer(r, "t1", "b").screen).xtversion = "none";
	};
	const fails = (over: object = {}): Cause => ({
		id: "no-reply",
		text: "A reason.",
		fails: [
			{
				run: "se-upgrade-killone",
				fact: "b.t1.xtversion",
				observed: "none",
				...over,
			},
		],
	});
	const files = changed("se-upgrade-killone", noReply);

	test("a named failing fact stands", () => {
		expect(findings(files, [fails()])).toEqual([]);
	});

	for (const over of [
		{ run: "se-relaunch-candidate" },
		{ fact: "a.t1.xtversion" },
		{ observed: "another" },
	])
		test(`a cause that states another ${Object.keys(over)[0]}`, () => {
			const got = findings(files, [fails(over)]);
			expect(got).toContain(
				`${SESSIONS_DIR}/se-upgrade-killone.json: b.t1.xtversion fails with no cause: none`,
			);
			expect(got.some((f) => f.startsWith("cause no-reply is unused"))).toBe(
				true,
			);
		});

	test("a cause that names nothing", () => {
		const empty: Cause = { id: "empty", text: "A.", fails: [] };
		expect(
			findings(
				changed("", () => undefined),
				[empty],
			),
		).toEqual(["cause empty is unused: it names no result"]);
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
		putPins(ROOT, root);
		for (const f of files) put(f.path, f.text);
		if (rows !== null) put(SESSIONS_ROWS, rows);
		return checkCases(root, [], []);
	};
	const files = changed("", () => undefined);

	test("with every record and its rows passes", () => {
		const report = tree("good", files, caseRows(files, []));
		expect(report.errors).toEqual([]);
		expect(report.status).toBe(0);
		const n = Object.keys(SESSION_RUNS).length;
		expect(report.receipt).toContain(`RAN|guest-sessions|records=${n} of ${n}`);
	});
	test("with no record fails", () => {
		const report = tree("empty", [], "");
		expect(report.status).toBe(1);
		expect(report.receipt).toContain(
			`FAIL|guest-sessions|records=0 of ${Object.keys(SESSION_RUNS).length}`,
		);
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
	const held = (r: SessionCaseRecord) =>
		must(r.panes.find((p) => seen(r, "t1", p.label).daemon.alive)).label;
	/** Remove the events that say a session was back (1) or had ended (0). */
	const without = (r: SessionCaseRecord, label: string, state: 0 | 1) =>
		events(r, "t1", (e) =>
			e.endsWith(` ${label} daemon=${state} client=${state}`) ? [] : [e],
		);
	/** A session past the limit is back in place of one below it. */
	const reopenedPast = (r: SessionCaseRecord) => {
		const [from, to] = [held(r), past(r)];
		events(r, "t1", (e) => [
			e.replace(` ${from} daemon=1 client=1`, ` ${to} daemon=1 client=1`),
		]);
	};

	/** By run and fact, the changes that must each make that fact fail. */
	const conditions: Record<string, Record<string, Edit[]>> = {
		"se-relaunch-candidate": {
			"a.t1.daemon": [
				["looks.g1.sessions.a.daemon.alive", false],
				["looks.t1.sessions.a.daemon.pid", 1],
				["looks.t1.sessions.a.daemon.start", 1],
			],
			"a.t1.shell": [
				["looks.g1.sessions.a.shell.alive", false],
				["looks.t1.sessions.a.shell.pid", 1],
				["looks.t1.sessions.a.shell.start", 1],
				["looks.t1.sessions.a.shell.ppid", 1],
				["looks.t1.sessions.a.shell.name", "sh"],
			],
			"a.t1.trap": [
				["looks.g1.sessions.a.trap.answered", false],
				["looks.t1.sessions.a.trap.digest", other],
				["looks.t1.sessions.a.trap.pid", 1],
				[
					"the answer is not after the one before",
					(r: SessionCaseRecord) => {
						seen(r, "t1", "a").trap.t = seen(r, "g1", "a").trap.t;
					},
				],
			],
			"a.t1.counter": [
				["counters.a.breaks", 1],
				["looks.t0.sessions.a.counter", { n: null, t: null }],
				["looks.t1.sessions.a.counter", { n: null, t: null }],
				[
					"did not advance",
					(r: SessionCaseRecord) => {
						const [from, to] = [seen(r, "t0", "a"), seen(r, "t1", "a")];
						to.counter = { ...from.counter };
						to.t = from.t;
					},
				],
				[
					"stopped before the look",
					(r: SessionCaseRecord) => {
						seen(r, "t1", "a").t += 6;
					},
				],
				[
					"a line before the series",
					(r: SessionCaseRecord) => {
						series(r).n += 500;
						seen(r, "t1", "a").counter.n =
							must(seen(r, "t1", "a").counter.n) + 500;
					},
				],
				["counters.a.ticks", "100 100"],
				["looks.t0.sessions.a.counter.t", 0.5],
				[
					"the time after",
					(r: SessionCaseRecord) => {
						seen(r, "t1", "a").counter.t =
							must(seen(r, "t1", "a").counter.t) - 0.5;
					},
				],
				[
					"one pause past the bound, made up by the ten lines after it",
					(r: SessionCaseRecord) => {
						const at = must(seen(r, "g1", "a").counter.n) - series(r).n;
						const ticks = series(r).ticks.split(" ").map(Number);
						series(r).ticks = ticks
							.map((d, i) =>
								i === at ? 501 : i > at && i <= at + 10 ? d - 40.1 : d,
							)
							.join(" ");
					},
				],
				["the clock went back", (r: SessionCaseRecord) => tick(r, -101)],
			],
			"a.t1.client": [
				["looks.g1.sessions.a.client.count", 1],
				["looks.t1.sessions.a.client.under_app", 0],
				["looks.t1.sessions.a.client.name", "zmx-ffffffffffffffff"],
				[
					"no recorded client",
					(r: SessionCaseRecord) => {
						seen(r, "g1", "a").zmx_copy = null;
						seen(r, "t1", "a").client.name = null;
					},
				],
			],
			"a.t1.pane-id": [
				[
					"the session of b",
					(r: SessionCaseRecord) => {
						info(r, "t1", "a").session = info(r, "t1", "b").session;
					},
				],
				[
					"the surface of b",
					(r: SessionCaseRecord) => {
						info(r, "t1", "a").surface = info(r, "t1", "b").surface;
					},
				],
				[
					"not listed",
					(r: SessionCaseRecord) => {
						r.layouts.t1 = must(r.layouts.t1).slice(1);
					},
				],
			],
			"a.t1.working-directory": [
				["answers.t1.a.info.folder", "other"],
				["answers.t0.a.info.folder", "other"],
			],
			"a.t1.scrollback": [
				[
					"one short row less",
					(r: SessionCaseRecord) => history(r).short_rows--,
				],
				["answers.t1.a.history.short_sha256", other],
				["answers.t1.a.history", null],
			],
			"a.t1.wrapped-rows": [
				["answers.t1.a.history", null],
				[
					"one wrapped row more",
					(r: SessionCaseRecord) => history(r).wrapped_rows++,
				],
				["answers.t1.a.history.wrapped_sha256", other],
				["answers.t1.a.info.cols", 40],
			],
			"a.t1.xtversion": [["answers.t1.a.screen.xtversion", "none"]],
			"run.t1.layout": [
				[
					"another order",
					(r: SessionCaseRecord) => must(must(r.layouts.t1)[0])[0]?.reverse(),
				],
				[
					"empty",
					(r: SessionCaseRecord) => {
						r.layouts.t0 = [];
						r.layouts.t1 = [];
					},
				],
			],
		},
		"se-contracts-candidate": {
			"a.open.login-shell": [
				["answers.open.a.info.login", false],
				["answers.open.a.info.interactive", false],
				["answers.open.a.info.dash", false],
			],
			"a.open.environment": [
				["environment.a.YEN_SE_MARK", other],
				...["YEN_PERSISTENT_SESSION", "YEN_PERSISTENT_SESSION_ZMX"].map(
					(name): Edit => [
						name,
						(r: SessionCaseRecord) => {
							must(r.environment.a)[name] = other;
						},
					],
				),
			],
			"a.open.own-session": [
				["answers.open.a.info", null],
				[
					"no session",
					(r: SessionCaseRecord) => {
						info(r, "open", "a").session = null;
						must(r.panes[0]).session = null;
					},
				],
				["panes.0.session", null],
				[
					"another pane's session",
					(r: SessionCaseRecord) => {
						const [a, b] = [must(r.panes[0]), must(r.panes[1])];
						[a.session, b.session] = [b.session, a.session];
					},
				],
				[
					"the planted session",
					(r: SessionCaseRecord) => {
						info(r, "open", "a").session = PLANTED_SESSION;
						info(r, "open", "a").surface = PLANTED_SESSION;
						must(r.panes[0]).session = PLANTED_SESSION;
					},
				],
				["answers.open.a.info.surface", PLANTED_SESSION],
				["answers.open.a.info.marker", "10"],
				[
					"one session for two panes",
					(r: SessionCaseRecord) => {
						must(r.panes[1]).session = must(r.panes[0]).session;
					},
				],
			],
			"b.open.working-directory": [["answers.open.b.info.folder", "work/a"]],
			"c.open.pane-id": [["answers.open.c.info.surface", PLANTED_SESSION]],
			"a.open.records": [
				["looks.open.sessions.a.socket", "file"],
				["looks.open.sessions.a.owner.id", false],
				["looks.open.sessions.a.owner.path", false],
				["looks.open.sessions.a.owner.pid", 1],
				[
					"no client record",
					(r: SessionCaseRecord) => {
						seen(r, "open", "a").zmx_copy = null;
						seen(r, "open", "a").daemon.name = null;
					},
				],
				["looks.open.sessions.a.zmx_copy", "zmx-ffffffffffffffff"],
				["looks.open.sessions.a.tty_path", null],
				["looks.open.sessions.a.tty_path", "/dev/ttys999"],
				["looks.open.modes.bin", "755"],
			],
			"e.gone.ephemeral-command": [
				["ephemeral.found", false],
				["ephemeral.session", PLANTED_SESSION],
				["ephemeral.socket", "socket"],
				// Without its own UUID the look for its socket finds the folder.
				["ephemeral.surface", null],
				["ephemeral.under_app", false],
				["ephemeral.under_zmx", true],
				["ephemeral.alive_after_app", true],
			],
			"b.ended.intentional-end": [
				["looks.ended.sessions.b.daemon.alive", true],
				["looks.ended.sessions.b.shell.alive", true],
				["looks.ended.sessions.b.socket", "socket"],
			],
			"b.swept.records-removed": [
				["looks.swept.sessions.b.records.zmx", "file"],
				["looks.swept.sessions.b.records.owner", "file"],
				["looks.swept.sessions.b.records.tty", "file"],
				[
					"looks.swept.sessions.a.records",
					{ zmx: "absent", owner: "absent", tty: "absent" },
				],
			],
		},
		"se-faults-candidate": {
			"unreadable.t2.daemon": [
				["looks.g2.sessions.unreadable.daemon.alive", false],
			],
			"missing.t1.reattached": [
				["looks.t1.sessions.missing.client.under_app", 0],
			],
			"malformed.t1.reattached": [
				["looks.t1.sessions.malformed.client.under_app", 1],
				["looks.t1.sessions.malformed.daemon.alive", false],
			],
			"unreadable.t2.repaired": [
				["looks.t2.sessions.unreadable.client.under_app", 0],
				["looks.t2.sessions.unreadable.daemon.alive", false],
			],
			"stale.t1.stale-cleared": [
				["looks.t1.sessions.stale.socket", "socket"],
				["looks.t1.sessions.stale.daemon.alive", true],
				["looks.t1.app.alive", false],
			],
		},
		"se-interrupt-candidate": {
			"r1.t1.client": [
				["looks.t1.sessions.r1.client.under_app", 0],
				["looks.t1.sessions.r1.daemon.alive", false],
			],
			"run.g2.interrupted": [
				[
					"no kill",
					(r: SessionCaseRecord) =>
						events(r, "interrupt", (e) => (e.startsWith("killed") ? [] : [e])),
				],
				...[0, 8].map(
					(back): Edit => [
						`killed with ${back} back`,
						(r: SessionCaseRecord) =>
							events(r, "interrupt", (e) => [
								e.replace(/^(killed [\d.]+) \d+/, `$1 ${back}`),
							]),
					],
				),
				["looks.g2.app.alive", true],
			],
		},
		"se-limit-candidate": {
			"run.t1.split-windows": [
				[
					"one window",
					(r: SessionCaseRecord) => {
						r.layouts.t0 = [[must(r.layouts.t0).flat(2)]];
					},
				],
			],
			"run.t1.adopted": [
				["too few", (r: SessionCaseRecord) => without(r, held(r), 1)],
				["others than the lowest", reopenedPast],
			],
			"run.t1.waits": [
				["too few reopened", (r: SessionCaseRecord) => without(r, held(r), 1)],
				["one past the limit reopened", reopenedPast],
				["ended before the grace", (r: SessionCaseRecord) => endAt(r, 20)],
			],
			"run.t1.timed-end": [
				["long after the grace", (r: SessionCaseRecord) => endAt(r, 80)],
				["never ended", (r: SessionCaseRecord) => without(r, past(r), 0)],
				[
					"daemon left",
					(r: SessionCaseRecord) => {
						seen(r, "t1", past(r)).daemon.alive = true;
					},
				],
				[
					"socket left",
					(r: SessionCaseRecord) => {
						seen(r, "t1", past(r)).socket = "socket";
					},
				],
			],
		},
	};
	test.each(Object.entries(conditions))("%s", (run, facts) => {
		const record = () => JSON.parse(must(good.get(run))) as SessionCaseRecord;
		expect(missedEdits(run, record, facts)).toEqual([]);
	});
});

describe("the interrupted recovery", () => {
	// With `window-save-state = never` the interrupted launch opens a window of
	// its own, and that session is an orphan of the next launch too. One session
	// past the limit waits by design, so the plan stays below it.
	test.each(["candidate", "upgrade", "control"])(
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
		ended: endedScript("a"),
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

	/** The wait run here on a folder of its own, with its limit cut to 2 turns. */
	const runHere = (text: string, dir: string) =>
		spawnSync("/bin/sh", ["-s"], {
			input: text.replaceAll(SE_DIR, dir).replaceAll(" -lt 80 ]", " -lt 2 ]"),
			encoding: "utf8",
			env: { HOME: dir, NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			timeout: 20_000,
		});

	test("the wait for an ended session goes on while its daemon or its socket is there, and no longer than its limit", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-241-"));
		const state = join(dir, ".local/state/yen/zmx");
		mkdirSync(state, { recursive: true });
		const gone = spawnSync("/usr/bin/true").pid;
		const script = endedScript("b");
		expect(script).toContain(" -lt 80 ]");
		const turns = (daemon: number) => {
			writeFileSync(join(dir, "sessions.txt"), `b ${UUID} 1 ${daemon}\n`);
			const r = runHere(`${script}echo "turns=$i"\n`, dir);
			expect(r.stdout).toContain("marker=se-ended-b\n");
			return r.stdout.match(/turns=(\d+)/)?.[1];
		};
		expect(turns(gone)).toBe("0");
		expect(turns(process.pid)).toBe("2");
		const socket = Bun.listen({
			unix: join(state, UUID),
			socket: { data: () => undefined },
		});
		expect(turns(gone)).toBe("2");
		socket.stop(true);
		rmSync(dir, { recursive: true, force: true });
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
			() => endedScript(bad),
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

test("the session home leaves each pane on the installed app's own CLI", () => {
	const home = mkdtempSync(join(tmpdir(), "yen-session-home-"));
	const bin = join(home, "stubs");
	mkdirSync(bin);
	writeFileSync(join(bin, "defaults"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	const ran = spawnSync(
		"/usr/bin/env",
		[
			"-i",
			`HOME=${home}`,
			`PATH=${bin}:/usr/bin:/bin`,
			"/bin/sh",
			"-c",
			sessionHomeScript([], {}),
		],
		{ encoding: "utf8" },
	);
	expect([ran.status, ran.stdout.includes("marker=se-home")]).toEqual([
		0,
		true,
	]);
	const rc = readFileSync(join(home, ".zshrc"), "utf8");
	rmSync(home, { recursive: true });
	expect(rc).toContain(sessionsRcFragment());
	expect(rc).not.toContain("YEN_BIN_DIR");
});
