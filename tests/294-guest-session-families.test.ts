import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, readRegistry } from "../scripts/lib/rebuild-data";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	actionFileScript,
	actionStep,
	buildUseScript,
	closeFileScript,
	copiesScript,
	fakeHomeScript,
	findShellScript,
	killSessionScript,
	killStep,
	launchSessionsScript,
	loopbackScript,
	orphanSessionScript,
	reaperPrefsScript,
	STALE_LIST_SECONDS,
	staleListScript,
	sweepStampScript,
	UNNAMED_COPY,
	waitScript,
	waitStep,
} from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
	checkCases,
	readCases,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	judge,
	type PaneRecord,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	buildUseOf,
	ephemeralOf,
	foundOf,
	lookOf,
	loopbackOf,
	staleOf,
} from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	AWAITING,
	KILLED_CAUSE,
	LONG_HOME,
	LOOPBACK_FACTS,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_ROWS,
	SHORT_HOME,
	SURVIVE,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { CliBundle } from "./fixtures/cli-bundle";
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

setDefaultTimeout(60_000);

// The session families that tests/241 does not hold (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest): the operations a person does in
// a running app, an upgrade with one daemon killed, the reaper's grace across a
// quit, the zmx build of each session, and the remote CLI against a loopback
// sshd. Each condition of each fact is proved on a record that keeps the
// contract except for that condition.

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const [OPS, KILLONE, REAPER, BUILD, LOOPBACK] = [
	"se-ops-candidate",
	"se-upgrade-killone",
	"se-reaper-restart",
	"se-zmx-build",
	"se-cli-loopback",
];
const texts = new Map(
	Object.keys(SESSION_RUNS).map((run) => [
		run,
		canonicalJson(simulatedRecord(run, pins)),
	]),
);
const good = (run: string) =>
	JSON.parse(must(texts.get(run))) as SessionCaseRecord;
const mkdir = (dir: string, name: string) => {
	mkdirSync(join(dir, name), { recursive: true });
	return join(dir, name);
};
const id = (r: SessionCaseRecord, label: string) =>
	must(r.panes.find((p) => p.label === label)?.session);
const pidOf = (r: SessionCaseRecord, label: string) =>
	must(r.panes.find((p) => p.label === label)).pid;
const OTHER_UUID = "ABCDEF01-2222-4333-8444-555555555555";

const files = (run = "", change: Change = () => undefined): CaseFile[] =>
	[...texts].map(([name, text]) => {
		const path = `${SESSIONS_DIR}/${name}.json`;
		if (name !== run) return { path, text };
		const r = good(run);
		change(r);
		r.facts = judge(r, planOf(run));
		return { path, text: canonicalJson(r) };
	});
const findings = (run: string, change: Change) => {
	const list = files(run, change);
	return caseFindings(list, caseRows(list, []), pins, [], [], {}).map((f) =>
		f.replace(`${SESSIONS_DIR}/${run}.json: `, ""),
	);
};

type Seen = SessionCaseRecord;
/** The planned layout of a stage still shows the pane. */
const shown = (stage: string, label: string): Edit => [
	`${label} left in ${stage}`,
	(r: Seen) => must(r.layouts[stage]).push([[id(r, label)]]),
];
/** When a watch saw a session end, by the record's launches; null for never. */
const endAt = (
	stage: string,
	label: string,
	at: ((r: Seen) => number) | null,
): Edit => [
	`${label} ended in ${stage} at ${at}`,
	(r: Seen) => {
		const w = must(r.watches[stage]);
		w.events = w.events.filter(
			(e) => !new RegExp(`^[\\d.]+ ${label} daemon=0 `).test(e),
		);
		if (at) w.events.push(`${at(r).toFixed(2)} ${label} daemon=0 client=0`);
	},
];

describe("each condition of each fact", () => {
	test("the operations", () => {
		const facts: Record<string, Edit[]> = {
			"run.open.own-session": [
				["found/open.s/session", null],
				[
					"a tab in the first pane's session",
					(r: Seen) =>
						Object.assign(must(r.found?.["open.t"]), {
							session: id(r, "a"),
							surface: id(r, "a"),
						}),
				],
				["found/open.s/surface", OTHER_UUID],
				["found/open.s/under_zmx", false],
				["found/open.t/socket", "absent"],
				["found/open.t/found", false],
			],
			"u.closed.undo-keeps": [
				shown("closed-u", "u"),
				[
					"an undo that did not bring it back",
					(r: Seen) => {
						r.layouts.undo = must(r.layouts.undo).map((w) =>
							w.map((t) => t.filter((x) => x !== id(r, "u"))),
						);
					},
				],
				["looks.closed.sessions.u.daemon.alive", false],
				["looks.closed.sessions.u.shell.pid", 1],
				["looks.closed.sessions.u.socket", "absent"],
				["looks.closed.sessions.u.client.under_app", 0],
			],
			"k.swept.close-ends": [
				shown("closed-k", "k"),
				["looks.closed.sessions.k.daemon.alive", true],
				["looks.closed.sessions.k.shell.alive", true],
				["looks.closed.sessions.k.socket", "socket"],
				["looks.swept.sessions.k.records.zmx", "file"],
				["looks.swept.sessions.k.records.owner", "file"],
				["looks.swept.sessions.k.records.tty", "file"],
			],
			"q.t1.quit-ends": [
				shown("closed-q", "q"),
				["looks.g1.sessions.q.daemon.alive", true],
				["looks.g1.sessions.q.socket", "socket"],
				shown("t1", "q"),
			],
			"d.t1.fresh-shell": [
				[
					"a kill that failed",
					(r: Seen) => {
						must(r.commands.find((c) => c.command === "kill")).exit = 1;
					},
				],
				["looks.g1.sessions.d.daemon.alive", true],
				[
					"the old shell",
					(r: Seen) => {
						must(r.found?.["t1.d"]).pid = pidOf(r, "d");
					},
				],
				["found/t1.d/folder", "work/a"],
				["found/t1.d/found", false],
			],
			"a.t1.owner-rewritten": [
				[
					"the first launch's pid after the relaunch",
					(r: Seen) => {
						must(r.looks.t1?.sessions.a).owner.pid = must(r.launches[0]).pid;
					},
				],
				["looks.open.sessions.a.owner.pid", 1],
				["looks.open.sessions.a.owner.id", false],
				["looks.t1.sessions.a.owner.path", false],
			],
			"n.t2.new-tab-ephemeral": [
				[
					"a session",
					(r: Seen) => {
						const f = must(r.found?.["t2.n"]);
						f.session = f.surface;
					},
				],
				["found/t2.n/under_zmx", true],
				["found/t2.n/under_app", false],
				["found/t2.n/socket", "socket"],
				["found/t2.n/found", false],
			],
			"p.t3.daemon": [["looks.t3.sessions.p.daemon.alive", false]],
			"p.t3.client": [["looks.t3.sessions.p.client.under_app", 0]],
			"o.t3.reaper-off": [
				["stamps.t3", "2030-01-01 00:00:00 +0000"],
				[
					"no sweep stamp before",
					(r: Seen) => Object.assign(must(r.stamps), { g3: null, t3: null }),
				],
				["looks.t3.sessions.o.daemon.alive", false],
				["looks.t3.sessions.o.socket", "absent"],
				[
					"a launch shorter than three sweeps",
					(r: Seen) => {
						must(r.looks.t3).t = must(r.launches[2]).t + 10;
					},
				],
			],
			"l.t4.long-path-ephemeral": [
				[
					"a session",
					(r: Seen) => {
						const f = must(r.found?.["t4.l"]);
						f.session = f.surface;
					},
				],
				["found/t4.l/socket", "socket"],
				["found/t4.l/path_bytes", 90],
				["found/t4.l/under_zmx", true],
				["found/t4.l/found", false],
			],
		};
		expect(missedEdits(OPS, () => good(OPS), facts)).toEqual([]);
	});

	test("the fresh shell of the killed pane", () => {
		const facts: Record<string, Edit[]> = {
			"a.t1.fresh-shell": [
				["found/t1.a/found", false],
				[
					"the old shell",
					(r: Seen) => {
						must(r.found?.["t1.a"]).pid = pidOf(r, "a");
					},
				],
				["found/t1.a/folder", "work/b"],
				["found/t1.a/session", OTHER_UUID],
				["found/t1.a/under_zmx", false],
				["found/t1.a/socket", "absent"],
			],
		};
		expect(missedEdits(KILLONE, () => good(KILLONE), facts)).toEqual([]);
	});

	test("the reaper", () => {
		const { grace = 0, interval = 0 } = planOf(REAPER);
		const swept = (r: Seen) => must(r.launches[1]).t + Math.min(30, interval);
		const facts: Record<string, Edit[]> = {
			"o.t2.restarted": [
				endAt("t2", "o", (r) => swept(r) + grace - 2),
				endAt("t2", "o", (r) => swept(r) + grace + 2 * interval + 10),
				endAt("t2", "o", null),
				endAt("t1", "o", (r) => must(r.launches[0]).t + 22),
			],
			"x.t1.not-adopted": [
				[
					"a client on the other copy's orphan",
					(r: Seen) =>
						must(r.watches.t1).events.push("30.00 x daemon=1 client=1"),
				],
				endAt("t1", "x", () => 25),
			],
			"run.t2.long-quit": [
				[
					"a quit shorter than planned",
					(r: Seen) => {
						must(r.launches[1]).t -= 30;
					},
				],
			],
		};
		expect(missedEdits(REAPER, () => good(REAPER), facts)).toEqual([]);
	});

	test("the zmx build of each session", () => {
		const early: Edit = [
			"a listing before the relaunch's first sweep",
			(r: Seen) => {
				must(r.copies?.t1).t = must(r.launches[1]).t + 5;
			},
		];
		const facts: Record<string, Edit[]> = {
			"a.cli.listed": [
				["builds/cli.a/listed", "unreachable"],
				["builds/cli.a/list_exit", 1],
			],
			"a.cli.attached": [
				["builds/cli.a/attach_client", "zmx"],
				["builds/cli.a/attach_client", null],
				["builds/cli.a/attached_state", "detached"],
				["builds/cli.a/daemon_after_attach", false],
			],
			"a.cli.killed": [
				["builds/cli.a/kill_ran", "zmx"],
				["builds/cli.a/said_ended", false],
				["builds/cli.a/daemon_after_kill", true],
				["builds/cli.a/copy", null],
			],
			"run.t1.copy-kept": [
				[
					"the session's copy deleted",
					(r: Seen) => {
						const list = must(r.copies?.t1);
						const { copy } = must(r.builds?.["cli.a"]);
						list.names = list.names.filter((n) => n !== copy);
					},
				],
				early,
				// The reaper keeps a copy with the candidate's own name as the current one.
				["builds/cli.a/same_as_current", true],
			],
			"run.t1.unnamed-deleted": [
				[
					"the planted copy kept",
					(r: Seen) => must(r.copies?.t1).names.push(UNNAMED_COPY),
				],
				["faults", []],
				early,
			],
		};
		expect(missedEdits(BUILD, () => good(BUILD), facts)).toEqual([]);
	});

	test("the remote CLI against the loopback sshd", () => {
		const facts: Record<string, Edit[]> = Object.fromEntries(
			Object.entries(LOOPBACK_FACTS).map(([fact, checks]) => [
				`run.loopback.${fact}`,
				checks.flatMap(({ label }): Edit[] => [
					[`loopback/checks/${label}/actual`, "77"],
					[
						`${label} was never printed`,
						(r: Seen) => delete must(r.loopback).checks[label],
					],
				]),
			]),
		);
		facts["run.loopback.reattach"]?.push([
			"no start time at all",
			(r: Seen) => {
				const c = must(r.loopback).checks["same session, same start time"];
				Object.assign(must(c), { actual: "", expected: "" });
			},
		]);
		facts["run.loopback.young-dead-socket-kept"] = [
			["loopback.stale.young.state", "detached"],
			["loopback.stale.young.state", "absent"],
			["loopback.stale.young.exit", 142],
			["loopback.stale.young.socket_after", "absent"],
			["loopback.stale.young.age", 10],
			["loopback.stale.young.age", null],
			["loopback", null],
		];
		facts["run.loopback.old-dead-socket-removed"] = [
			["loopback.stale.old.state", "detached"],
			["loopback.stale.old.state", "absent"],
			["loopback.stale.old.exit", 142],
			["loopback.stale.old.socket_after", "socket"],
			["loopback.stale.old.age", 9],
			["loopback.stale.old.age", null],
			["loopback", null],
		];
		expect(missedEdits(LOOPBACK, () => good(LOOPBACK), facts)).toEqual([]);
	});
});

describe("the listings of a dead session's socket", () => {
	const zmx = join(ROOT, "yen-terminal/customizations/vendor/zmx/zmx");
	const roots: string[] = [];
	afterAll(() => {
		for (const dir of roots) rmSync(dir, { force: true, recursive: true });
	});
	const hasZmx = () =>
		requireGeneratedPath(
			zmx,
			"the dead-socket listings",
			"run scripts/48-vendor-zmx.sh",
		);
	/**
	 * The guest's script on this tree's CLI, free of this Mac's load: the young
	 * socket is dated a minute ahead, so it stays young, and each limit is long.
	 */
	const steady = (control: boolean) => {
		let text = staleListScript(control);
		for (const [from, to] of [
			[
				'touch -c "$Z/$u"',
				'touch -c -t "$(date -v+1M +%Y%m%d%H%M.%S)" "$Z/$u"',
			],
			[`alarm ${STALE_LIST_SECONDS}`, "alarm 60"],
			["alarm 20", "alarm 60"],
			["$i -lt 40", "$i -lt 240"],
		] as const) {
			expect(text.split(from), from).toHaveLength(2);
			text = text.replace(from, () => to);
		}
		return text;
	};
	/** The 2 facts, from the guest's own script on this tree's CLI and the real zmx. */
	const factsOf = (control: boolean) => {
		// A socket path has at most 103 bytes.
		const dir = realpathSync(mkdtempSync("/tmp/yds-"));
		roots.push(dir);
		const app = new CliBundle(mkdir(dir, "stage/candidate"));
		cpSync(zmx, join(app.resources, "bin/zmx"));
		mkdir(dir, "sv");
		mkdir(dir, "se");
		const exe = join(app.contents, "MacOS/yen");
		app.script(exe, "exit 1");
		const run = spawnSync("/bin/sh", ["-s"], {
			encoding: "utf8",
			env: { NODE_ENV: "test", HOME: dir, PATH: "/usr/bin:/bin" },
			input: steady(control)
				.replaceAll("/Users/Shared/yen-run", dir)
				.replaceAll("/Applications/YEN.app", dirname(app.contents)),
		});
		expect([run.status, run.stderr]).toEqual([0, ""]);
		const markers = new Map(
			run.stdout
				.split("\n")
				.filter((l) => l.includes("="))
				.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
		);
		expect(markers.get("marker")).toBe("se-stale");
		const r = good(LOOPBACK);
		must(r.loopback).stale = staleOf(markers);
		return Object.fromEntries(
			judge(r, planOf(LOOPBACK))
				.filter((f) => f.fact.includes("dead-socket"))
				.map((f) => [f.fact, f.holds]),
		);
	};
	const result = (young: boolean, old: boolean) => ({
		"young-dead-socket-kept": young,
		"old-dead-socket-removed": old,
	});

	test("hold for this tree's CLI, and both fail when the daemon lives", () => {
		if (!hasZmx()) return;
		expect(factsOf(false)).toEqual(result(true, true));
		expect(factsOf(true)).toEqual(result(false, false));
	}, 240_000);
});

describe("the check of the records", () => {
	const other = "cd".repeat(32);
	test("holds each step the plan has, taken with the candidate", () => {
		const cases: [string, Edit, string][] = [
			[
				OPS,
				[
					"no shell",
					(r: Seen) => Reflect.deleteProperty(must(r.found), "t2.n"),
				],
				"the found shells are not the plan's",
			],
			[
				OPS,
				[
					"one stamp more",
					(r: Seen) => {
						must(r.stamps).extra = null;
					},
				],
				"the stamps are not the plan's",
			],
			[
				OPS,
				["found/open.s/installed_sha256", other],
				"found shell open.s was taken with another bundle than the candidate",
			],
			[
				LOOPBACK,
				["loopback.installed_sha256", other],
				"the loopback was taken with another bundle than the candidate",
			],
			[LOOPBACK, ["loopback", null], "the loopback steps are not the plan's"],
			// A check that no fact reads, and one whose label comes twice, show only here.
			[
				LOOPBACK,
				["loopback.exit", 1],
				"run.loopback.exit fails with no cause: exit 1",
			],
			[
				LOOPBACK,
				["loopback.exit", null],
				"run.loopback.exit fails with no cause: exit none",
			],
			[BUILD, ["builds", {}], "the build steps are not the plan's"],
			[BUILD, ["copies", {}], "the copy listings are not the plan's"],
			[
				BUILD,
				["builds/cli.a/installed_sha256", pins.release.executable_sha256],
				"the build step cli.a was taken with another bundle than the candidate",
			],
			[
				BUILD,
				["builds/cli.a/running_pid", 77],
				"the build step cli.a ran beside an app where the plan has none",
			],
			[
				KILLONE,
				["found/t1.a/found", false],
				"a.t1.fresh-shell fails with no cause: not found",
			],
		];
		for (const [run, change, finding] of cases)
			expect(findings(run, (r) => edit(r, change))).toContain(finding);
	});

	test("the long home passes the socket path limit, and the control's home does not", () => {
		const path = (home: string) =>
			`${home}/.local/state/yen/zmx/${OTHER_UUID}`.length;
		expect(path(LONG_HOME)).toBeGreaterThan(103);
		expect(path(SHORT_HOME)).toBeLessThanOrEqual(103);
	});
});

describe("an upgrade with one daemon killed", () => {
	const survival = (f: { session: string; fact: string }) =>
		f.session === "a" && (SURVIVE as readonly string[]).includes(f.fact);

	test("fails the killed session's survival facts and holds every other fact", () => {
		const facts = judge(good(KILLONE), planOf(KILLONE));
		expect(facts.filter((f) => !f.holds)).toEqual(facts.filter(survival));
		expect(
			facts.filter((f) => f.session === "a").map((f) => f.fact),
		).toHaveLength(SURVIVE.length + 1);
	});

	test("is a finding when a survival fact of the killed session holds, or one of another session fails", () => {
		expect(
			findings(KILLONE, (r) => {
				const [g, t] = [r.looks.g1, r.looks.t1].map((l) => must(l?.sessions.a));
				must(t).daemon = { ...must(g).daemon };
			}).filter((f) => f.startsWith("the killed session a holds")),
		).toEqual([expect.stringMatching(/^the killed session a holds daemon: /)]);
		expect(
			findings(KILLONE, (r) => {
				must(r.looks.t1?.sessions.b).daemon.alive = false;
			}),
		).toContainEqual(
			expect.stringMatching(/^b\.t1\.daemon fails with no cause: /),
		);
	});

	test("writes the killed facts as failing by the planned kill", () => {
		const rows = caseRows(files(), [])
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Record<"run" | "session" | "fact", string>)
			.filter((r) => r.run === KILLONE);
		expect(rows.filter(survival)).toHaveLength(SURVIVE.length);
		for (const r of rows)
			expect(r).toMatchObject(
				survival(r)
					? { result: "fails", cause: KILLED_CAUSE, control: "no" }
					: { cause: "none" },
			);
	});
});

describe("the session-case row set", () => {
	test("names every fact, stage and cause that a run gives, and no other fact", () => {
		const spec = must(
			readRegistry(ROOT).sets.find((s) => s.name === "session-cases"),
		);
		const enums = must(spec.enums);
		const all = Object.keys(SESSION_RUNS).flatMap((run) =>
			judge(good(run), planOf(run)),
		);
		const held = readFileSync(join(ROOT, "rebuild", spec.file), "utf8")
			.trim()
			.split("\n")
			.map((line) => (JSON.parse(line) as { fact: string }).fact);
		const facts = new Set(all.map((f) => f.fact));
		const known = new Set([...facts, ...held]);
		expect([...facts].filter((f) => !enums.fact?.includes(f))).toEqual([]);
		expect(must(enums.fact).filter((f) => !known.has(f))).toEqual([]);
		expect(all.filter((f) => !enums.stage?.includes(f.stage))).toEqual([]);
		expect(enums.cause).toContain(KILLED_CAUSE);
	});
});

describe("runs awaiting their first record", () => {
	const root = mkdtempSync(join(tmpdir(), "yen-294-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const some = files().filter((f) => !f.path.endsWith(`/${OPS}.json`));
	const findingsWith = (awaiting: Record<string, string>) =>
		caseFindings(some, caseRows(some, []), pins, [], [], awaiting);

	test("the committed records stand, and none of their runs awaits one", () => {
		const committed = readCases(ROOT).map(
			(f) => (JSON.parse(f.text) as { id: string }).id,
		);
		expect(committed.length).toBeGreaterThan(0);
		expect(committed.filter((run) => run in AWAITING)).toEqual([]);
		expect(checkCases(ROOT, []).errors).toEqual([]);
	});

	test("may lack a record while listed, and the receipt counts them", () => {
		const put = (path: string, text: string) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		putPins(ROOT, root);
		for (const f of some) put(f.path, f.text);
		put(SESSIONS_ROWS, caseRows(some, []));
		const all = texts.size;
		const listed = checkCases(root, [], [], {
			[OPS]: "waits for its first guest run",
		});
		expect(listed.errors).toEqual([]);
		expect(listed.receipt).toContain(`records=${all - 1} of ${all} awaiting=1`);
		expect(checkCases(root, [], [], {}).errors).toEqual([
			`FAIL ${OPS}: 0 committed records, not 1`,
		]);
	});

	test("are declared runs, each with the reason it has no record", () => {
		for (const [run, reason] of Object.entries(AWAITING))
			expect([run, run in SESSION_RUNS, reason.trim() !== ""]).toEqual([
				run,
				true,
				true,
			]);
		expect(findingsWith({ [OPS]: " " })).toContain(
			`${OPS}: awaits its first record with no reason`,
		);
		expect(findingsWith({ [OPS]: "x", "se-none": "x" })).toEqual([
			"se-none: awaits a first record but is not a declared run",
		]);
	});
});

describe("the markers of the steps", () => {
	const kv = (o: Record<string, string>) => new Map(Object.entries(o));

	test("a yes-or-no marker the guest did not print is an error and not a no", () => {
		const found = {
			found: "yes",
			pid: "12",
			under_app: "yes",
			under_zmx: "no",
			socket: "absent",
		};
		const live = {
			eph_found: "yes",
			eph_under_app: "yes",
			eph_under_zmx: "no",
		};
		const used = {
			same_as_current: "no",
			daemon_after_attach: "alive",
			said_ended: "yes",
			daemon_after_kill: "gone",
		};
		const sample = {
			app_alive: "no",
			"a.shell_alive": "no",
			"a.daemon_alive": "no",
			"a.client_count": "0",
			"a.clients_under_app": "0",
			"a.socket": "absent",
			"a.trap_answered": "no",
		};
		const pane = { label: "a" } as PaneRecord;
		const reads: [
			Record<string, string>,
			(m: Map<string, string>) => unknown,
		][] = [
			[found, foundOf],
			[live, (m) => ephemeralOf(m, kv({ eph_alive: "no" }))],
			[{ eph_alive: "no" }, (m) => ephemeralOf(kv(live), m)],
			[used, buildUseOf],
			[sample, (m) => lookOf(m.set("sample_t", "1"), [pane])],
		];
		for (const [markers, read] of reads) {
			expect(() => read(kv(markers))).not.toThrow();
			for (const key of Object.keys(markers)) {
				if (["pid", "socket"].includes(key)) continue;
				const { [key]: _, ...rest } = markers;
				expect(() => read(kv(rest)), key).toThrow(key.replace("a.", ""));
			}
		}
	});

	test("a found shell keeps no path, only the run's own folder", () => {
		const at = (pwd: string) =>
			foundOf(
				kv({
					found: "yes",
					pid: "12",
					out_pwd: pwd,
					out_session: "none",
					out_surface: OTHER_UUID,
					under_app: "yes",
					under_zmx: "no",
					socket: "absent",
					path_bytes: "120",
				}),
			);
		expect(at("/Users/Shared/yen-run/se/work/l").folder).toBe("work/l");
		expect(at("/Users/dev/private")).toMatchObject({
			found: true,
			folder: "other",
			pid: 12,
			session: null,
			surface: OTHER_UUID,
			under_app: true,
			under_zmx: false,
			socket: "absent",
			path_bytes: 120,
		});
		expect(foundOf(kv({ found: "no" })).found).toBe(false);
	});

	test("a loopback check keeps its actual and expected value, and no other label or text", () => {
		const got = loopbackOf(
			kv({
				installed_sha256: "ab".repeat(32),
				running_pid: "none",
				loopback_exit: "1",
				l_1: "PASS: changed host key (15)",
				l_2: "FAIL: list: expected 0, got /Users/dev/secret",
				l_3: "FAIL: same session, same start time: expected 1734567890, got ",
				l_4: "PASS: something else (0)",
			}),
		);
		expect(got.exit).toBe(1);
		expect(got.checks).toEqual({
			"changed host key": { actual: "15", expected: "15" },
			list: { actual: "other", expected: "0" },
			"same session, same start time": { actual: "", expected: "1734567890" },
		});
	});

	test("the listings of the young and the old dead socket are their own", () => {
		const got = staleOf(
			kv({
				stale_young_age: "0",
				stale_young_exit: "0",
				stale_young_state: "unreachable",
				stale_young_socket: "socket",
				stale_old_age: "none",
				stale_old_exit: "142",
				stale_old_state: "absent",
				stale_old_socket: "absent",
			}),
		);
		expect(got).toEqual({
			young: { age: 0, exit: 0, state: "unreachable", socket_after: "socket" },
			old: { age: null, exit: 142, state: "absent", socket_after: "absent" },
		});
	});
});

describe("the scripts of the steps", () => {
	const script35 = readFileSync(
		join(ROOT, "scripts/manual/35-verify-remote-attach-loopback.sh"),
		"utf8",
	);
	const probe = readFileSync(
		join(ROOT, "scripts/manual/35-remote-attach-probe.pl"),
		"utf8",
	);
	const scripts = [
		actionFileScript("split-s", OTHER_UUID, "new_split:right"),
		actionFileScript("tab-t", OTHER_UUID, "new_tab"),
		actionFileScript("undo", OTHER_UUID, "undo"),
		closeFileScript("u", OTHER_UUID),
		findShellScript("open", "s", null, 60, null),
		findShellScript("t4", "l", "l", 60, LONG_HOME),
		killSessionScript("d", "g1"),
		sweepStampScript("g3"),
		reaperPrefsScript(5, 5),
		orphanSessionScript("o"),
		fakeHomeScript(LONG_HOME, ["window-save-state = never"]),
		launchSessionsScript(4, "l", { CFFIXED_USER_HOME: LONG_HOME }),
		buildUseScript("a", "cli"),
		copiesScript("t1"),
		...[false, true].flatMap((control) => [
			loopbackScript(control, script35, probe),
			staleListScript(control),
		]),
	];

	test("parse as sh", () => {
		for (const input of scripts) {
			const r = spawnSync("/bin/sh", ["-n"], { input, encoding: "utf8" });
			expect([r.status, r.stderr]).toEqual([0, ""]);
		}
	});

	test("signal no process by name, send no event and touch no privacy, system or host-key setting", () => {
		for (const text of scripts)
			expect(text).not.toMatch(
				/pkill|killall|pgrep -f|keystroke|key code|System Events|osascript|pbcopy|pbpaste|tccutil|TCC\.db|sudo|systemsetup|StrictHostKeyChecking|python/,
			);
	});

	test("a step's name is the marker its script prints", () => {
		const steps: [string, string][] = [
			[
				actionStep("act-s"),
				actionFileScript("act-s", OTHER_UUID, "new_split:right"),
			],
			[killStep("g1", "d"), killSessionScript("d", "g1")],
			[waitStep(20), waitScript(20)],
		];
		for (const [name, text] of steps)
			expect(text).toContain(`echo "marker=${name}"`);
		for (const seconds of [0, 61]) expect(() => waitScript(seconds)).toThrow();
	});

	test("refuse an argument that could leave its quotes", () => {
		const bad = 'a"; x';
		for (const make of [
			() => actionFileScript(bad, OTHER_UUID, "new_tab"),
			() => actionFileScript("x", bad, "new_tab"),
			() => actionFileScript("x", OTHER_UUID, "close_all_windows" as "new_tab"),
			() => closeFileScript(bad, OTHER_UUID),
			() => closeFileScript("u", bad),
			() => findShellScript(bad, "s", null, 60, null),
			() => findShellScript("t1", "s", bad, 60, null),
			() => findShellScript("t1", "s", null, 0, null),
			() => findShellScript("t1", "s", null, 60, "/Users/dev/home"),
			() => killSessionScript(bad, "g1"),
			() => sweepStampScript(bad),
			() => reaperPrefsScript(0, 5),
			() => orphanSessionScript(bad),
			() => fakeHomeScript("/tmp/elsewhere", []),
			() => fakeHomeScript(LONG_HOME, ["x = 'y'"]),
			() => launchSessionsScript(4, "l", { CFFIXED_USER_HOME: "/Users/dev" }),
			() => loopbackScript(false, "echo 'YEN_35'\nYEN_35\n", probe),
		])
			expect(make).toThrow(/^unsafe /);
	});
});
