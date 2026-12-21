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
	actionFileScript,
	closeFileScript,
	fakeHomeScript,
	findShellScript,
	killSessionScript,
	launchSessionsScript,
	orphanSessionScript,
	reaperPrefsScript,
	sweepStampScript,
} from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
	checkCases,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	type FoundShell,
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import { foundOf } from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	AWAITING,
	CODED,
	CONTROL_FAILS,
	FAMILY_FACTS,
	LONG_HOME,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_ROWS,
	type SessionPlan,
	SHORT_HOME,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { PAIR_ROOT, pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// The session operations a person does in a running app (`_docs/16-rebuild.md`
// → Session operations in the guest): split and tab, undo of a close, close,
// close then quit, a session ended while no app runs, the owner record, the
// preference read at pane creation, the reaper with the preference off, and a
// socket path past the limit. Each condition of each fact is proved on a
// record that keeps the contract except for that condition.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const RUN = "se-ops-release";
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run = RUN) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;

const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const seen = (r: SessionCaseRecord, stage: string, label: string) =>
	must(r.looks[stage]?.sessions[label]);
const found = (r: SessionCaseRecord, key: string): FoundShell =>
	must(r.found?.[key]);
const id = (r: SessionCaseRecord, label: string) =>
	must(r.panes.find((p) => p.label === label)?.session);
const pane = (r: SessionCaseRecord, label: string) =>
	must(r.panes.find((p) => p.label === label));
const OTHER_UUID = "ABCDEF01-2222-4333-8444-555555555555";

type Change = (r: SessionCaseRecord) => void;

describe("the operations runs", () => {
	test("are declared for both apps and a control of 1.313", () => {
		for (const run of ["se-ops-release", "se-ops-candidate", "se-ops-control"])
			expect(planOf(run).family).toBe("ops");
		expect(planOf("se-ops-release").start).toBe("release");
		expect(planOf("se-ops-candidate").start).toBe("candidate");
		expect(planOf("se-ops-control")).toMatchObject({
			start: "release",
			control: true,
		});
	});

	test("judge one fact for each operation of the entry rows", () => {
		expect([...new Set(FAMILY_FACTS.ops)].sort()).toEqual(
			[
				"own-session",
				"undo-keeps",
				"close-ends",
				"quit-ends",
				"fresh-shell",
				"owner-rewritten",
				"new-tab-ephemeral",
				"daemon",
				"shell",
				"trap",
				"counter",
				"client",
				"reaper-off",
				"long-path-ephemeral",
			].sort(),
		);
	});

	test("break each fact in the control", () => {
		expect([...new Set(CONTROL_FAILS.ops.map(([, f]) => f))].sort()).toEqual(
			[...FAMILY_FACTS.ops].sort(),
		);
	});

	test("hold every fact on a record that keeps the contract", () => {
		for (const run of ["se-ops-release", "se-ops-candidate"])
			expect(judge(good(run), planOf(run)).filter((f) => !f.holds)).toEqual([]);
	});

	test("use a home whose socket path passes the limit, and a control home whose path does not", () => {
		const path = (home: string) =>
			`${home}/.local/state/yen/zmx/${OTHER_UUID}`.length;
		expect(path(LONG_HOME)).toBeGreaterThan(103);
		expect(path(SHORT_HOME)).toBeLessThanOrEqual(103);
	});
});

describe("each condition of each operation fact", () => {
	const conditions: [string, string, Change][] = [
		[
			"a split with no session",
			"run.open.own-session",
			(r) => {
				found(r, "open.s").session = null;
			},
		],
		[
			"a tab in the first pane's session",
			"run.open.own-session",
			(r) => {
				found(r, "open.t").session = id(r, "a");
				found(r, "open.t").surface = id(r, "a");
			},
		],
		[
			"a surface that is not its session",
			"run.open.own-session",
			(r) => {
				found(r, "open.s").surface = OTHER_UUID;
			},
		],
		[
			"a split with no daemon",
			"run.open.own-session",
			(r) => {
				found(r, "open.s").under_zmx = false;
			},
		],
		[
			"a tab that is not listed",
			"run.open.own-session",
			(r) => {
				found(r, "open.t").socket = "absent";
			},
		],
		[
			"a tab that never opened",
			"run.open.own-session",
			(r) => {
				found(r, "open.t").found = false;
			},
		],
		[
			"a close that left the pane",
			"u.closed.undo-keeps",
			(r) => {
				must(r.layouts["closed-u"]).push([[id(r, "u")]]);
			},
		],
		[
			"an undo that did not bring it back",
			"u.closed.undo-keeps",
			(r) => {
				r.layouts.undo = must(r.layouts.undo).map((w) =>
					w.map((t) => t.filter((x) => x !== id(r, "u"))),
				);
			},
		],
		[
			"a daemon that ended after the undo window",
			"u.closed.undo-keeps",
			(r) => {
				seen(r, "closed", "u").daemon.alive = false;
			},
		],
		[
			"another shell",
			"u.closed.undo-keeps",
			(r) => {
				seen(r, "closed", "u").shell.pid = 1;
			},
		],
		[
			"no socket",
			"u.closed.undo-keeps",
			(r) => {
				seen(r, "closed", "u").socket = "absent";
			},
		],
		[
			"no client under the app",
			"u.closed.undo-keeps",
			(r) => {
				seen(r, "closed", "u").client.under_app = 0;
			},
		],
		[
			"a pane the close left in its window",
			"k.swept.close-ends",
			(r) => {
				must(r.layouts["closed-k"]).push([[id(r, "k")]]);
			},
		],
		[
			"a daemon left",
			"k.swept.close-ends",
			(r) => {
				seen(r, "closed", "k").daemon.alive = true;
			},
		],
		[
			"a shell left",
			"k.swept.close-ends",
			(r) => {
				seen(r, "closed", "k").shell.alive = true;
			},
		],
		[
			"a socket left",
			"k.swept.close-ends",
			(r) => {
				seen(r, "closed", "k").socket = "socket";
			},
		],
		...(["zmx", "owner", "tty"] as const).map((k): [string, string, Change] => [
			`a ${k} record left`,
			"k.swept.close-ends",
			(r) => {
				seen(r, "swept", "k").records[k] = "file";
			},
		]),
		[
			"a pane the close left before the quit",
			"q.t1.quit-ends",
			(r) => {
				must(r.layouts["closed-q"]).push([[id(r, "q")]]);
			},
		],
		[
			"a daemon left after the quit",
			"q.t1.quit-ends",
			(r) => {
				seen(r, "g1", "q").daemon.alive = true;
			},
		],
		[
			"a socket left after the quit",
			"q.t1.quit-ends",
			(r) => {
				seen(r, "g1", "q").socket = "socket";
			},
		],
		[
			"a window for it after the relaunch",
			"q.t1.quit-ends",
			(r) => {
				must(r.layouts.t1).push([[id(r, "q")]]);
			},
		],
		[
			"a kill that failed",
			"d.t1.fresh-shell",
			(r) => {
				must(r.commands.find((c) => c.command === "kill")).exit = 1;
			},
		],
		[
			"a daemon the kill left",
			"d.t1.fresh-shell",
			(r) => {
				seen(r, "g1", "d").daemon.alive = true;
			},
		],
		[
			"the old shell",
			"d.t1.fresh-shell",
			(r) => {
				found(r, "t1.d").pid = pane(r, "d").pid;
			},
		],
		[
			"another folder",
			"d.t1.fresh-shell",
			(r) => {
				found(r, "t1.d").folder = "work/a";
			},
		],
		[
			"no new shell",
			"d.t1.fresh-shell",
			(r) => {
				found(r, "t1.d").found = false;
			},
		],
		[
			"the first launch's pid after the relaunch",
			"a.t1.owner-rewritten",
			(r) => {
				seen(r, "t1", "a").owner.pid = must(r.launches[0]).pid;
			},
		],
		[
			"another pid at first",
			"a.t1.owner-rewritten",
			(r) => {
				seen(r, "open", "a").owner.pid = 1;
			},
		],
		[
			"another identifier",
			"a.t1.owner-rewritten",
			(r) => {
				seen(r, "open", "a").owner.id = false;
			},
		],
		[
			"another path",
			"a.t1.owner-rewritten",
			(r) => {
				seen(r, "t1", "a").owner.path = false;
			},
		],
		[
			"a session",
			"n.t2.new-tab-ephemeral",
			(r) => {
				found(r, "t2.n").session = found(r, "t2.n").surface;
			},
		],
		[
			"a daemon",
			"n.t2.new-tab-ephemeral",
			(r) => {
				found(r, "t2.n").under_zmx = true;
			},
		],
		[
			"not under the app",
			"n.t2.new-tab-ephemeral",
			(r) => {
				found(r, "t2.n").under_app = false;
			},
		],
		[
			"a socket",
			"n.t2.new-tab-ephemeral",
			(r) => {
				found(r, "t2.n").socket = "socket";
			},
		],
		[
			"a tab that never opened",
			"n.t2.new-tab-ephemeral",
			(r) => {
				found(r, "t2.n").found = false;
			},
		],
		[
			"a daemon that ended with the preference off",
			"p.t3.daemon",
			(r) => {
				seen(r, "t3", "p").daemon.alive = false;
			},
		],
		[
			"no client with the preference off",
			"p.t3.client",
			(r) => {
				seen(r, "t3", "p").client.under_app = 0;
			},
		],
		[
			"a sweep while the preference was off",
			"o.t3.reaper-off",
			(r) => {
				must(r.stamps).t3 = "2030-01-01 00:00:00 +0000";
			},
		],
		[
			"no sweep stamp before",
			"o.t3.reaper-off",
			(r) => {
				const stamps = must(r.stamps);
				stamps.g3 = null;
				stamps.t3 = null;
			},
		],
		[
			"an orphan that ended",
			"o.t3.reaper-off",
			(r) => {
				seen(r, "t3", "o").daemon.alive = false;
			},
		],
		[
			"an orphan whose socket went",
			"o.t3.reaper-off",
			(r) => {
				seen(r, "t3", "o").socket = "absent";
			},
		],
		[
			"a launch shorter than three sweeps",
			"o.t3.reaper-off",
			(r) => {
				must(r.looks.t3).t = must(r.launches[2]).t + 10;
			},
		],
		[
			"a session",
			"l.t4.long-path-ephemeral",
			(r) => {
				found(r, "t4.l").session = found(r, "t4.l").surface;
			},
		],
		[
			"a socket",
			"l.t4.long-path-ephemeral",
			(r) => {
				found(r, "t4.l").socket = "socket";
			},
		],
		[
			"a path within the limit",
			"l.t4.long-path-ephemeral",
			(r) => {
				found(r, "t4.l").path_bytes = 90;
			},
		],
		[
			"a daemon",
			"l.t4.long-path-ephemeral",
			(r) => {
				found(r, "t4.l").under_zmx = true;
			},
		],
		[
			"no pane",
			"l.t4.long-path-ephemeral",
			(r) => {
				found(r, "t4.l").found = false;
			},
		],
	];
	for (const [name, fact, change] of conditions)
		test(`${fact} fails with ${name}`, () => {
			const r = good();
			const holds = () =>
				judge(r, planOf(RUN)).find(
					(f) => `${f.session}.${f.stage}.${f.fact}` === fact,
				)?.holds;
			expect(holds()).toBe(true);
			change(r);
			expect(holds()).toBe(false);
		});
});

describe("the operations record", () => {
	const files = (change: Change = () => undefined): CaseFile[] =>
		Object.keys(SESSION_RUNS).map((name) => {
			const r = good(name);
			if (name === RUN) {
				change(r);
				r.facts = judge(r, planOf(RUN));
			}
			return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
		});
	const findings = (list: CaseFile[]) =>
		caseFindings(list, caseRows(list, []), pins, [], [], {}).map((f) =>
			f.replace(`${SESSIONS_DIR}/${RUN}.json: `, ""),
		);

	test("holds the shells the plan found, and no other", () => {
		expect(
			findings(
				files((r) => {
					r.found = Object.fromEntries(
						Object.entries(must(r.found)).filter(([k]) => k !== "t2.n"),
					);
				}),
			),
		).toContain("the found shells are not the plan's");
	});

	test("holds the sweep stamps the plan read, and no other", () => {
		expect(
			findings(
				files((r) => {
					must(r.stamps).extra = null;
				}),
			),
		).toContain("the stamps are not the plan's");
	});

	test("names the bundle beside each found shell", () => {
		expect(
			findings(
				files((r) => {
					found(r, "open.s").installed_sha256 = "cd".repeat(32);
				}),
			),
		).toContain(
			"found shell open.s was taken with another bundle than the release",
		);
	});

	test("compares the found shells of the two apps", () => {
		const list = Object.keys(SESSION_RUNS).map((name) => {
			const r = good(name);
			if (name === "se-ops-candidate") found(r, "t2.n").under_zmx = true;
			if (name === "se-ops-candidate")
				r.facts = judge(r, planOf("se-ops-candidate"));
			return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
		});
		expect(
			caseFindings(list, caseRows(list, []), pins, [], [], {}).filter((f) =>
				f.startsWith("se-ops-candidate: found.t2.n differs"),
			).length,
		).toBe(1);
	});
});

describe("runs awaiting their first record", () => {
	const temp = mkdtempSync(join(tmpdir(), "yen-294-"));
	afterAll(() => rmSync(temp, { recursive: true, force: true }));
	const tree = (
		name: string,
		list: CaseFile[],
		listed: Record<string, string> = AWAITING,
	) => {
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
		for (const f of list) put(f.path, f.text);
		put(SESSIONS_ROWS, caseRows(list, []));
		return checkCases(root, [], [], listed);
	};
	const all = Object.keys(SESSION_RUNS).map((name) => ({
		path: `${SESSIONS_DIR}/${name}.json`,
		text: canonicalJson(good(name)),
	}));

	const awaiting = Object.keys(AWAITING);

	// The operations runs have their committed records, so none of them
	// awaits one, and a missing record of theirs is a finding.
	test("do not list the operations runs, which have records", () => {
		for (const run of ["se-ops-candidate", "se-ops-control", "se-ops-release"])
			expect(awaiting).not.toContain(run);
	});

	test("may lack a record while listed, and the receipt counts them", () => {
		const listed = { "se-ops-release": CODED };
		const report = tree(
			"awaiting",
			all.filter((f) => !f.path.endsWith("/se-ops-release.json")),
			listed,
		);
		expect(report.errors).toEqual([]);
		expect(report.receipt).toContain(
			`records=${Object.keys(SESSION_RUNS).length - 1} of ${Object.keys(SESSION_RUNS).length}`,
		);
		expect(report.receipt).toContain("awaiting=1");
	});

	test("are judged once they have one", () => {
		const report = tree("all", all);
		expect(report.errors).toEqual([]);
		expect(report.receipt).toContain("awaiting=0");
	});

	test("do not excuse another run", () => {
		const report = tree(
			"missing",
			all.filter((f) => !f.path.endsWith("/se-faults-candidate.json")),
		);
		expect(report.errors).toContain(
			"FAIL se-faults-candidate: 0 committed records, not 1",
		);
	});

	// Ruling 4 of the S9k resume note: the list holds only declared runs, each
	// with the reason it has no record yet.
	test("each name a declared run and the reason it has no record", () => {
		for (const [run, reason] of Object.entries(AWAITING)) {
			expect(SESSION_RUNS[run]).toBeDefined();
			expect(reason.trim().length).toBeGreaterThan(0);
		}
	});

	const some = all.filter((f) => !f.path.endsWith("/se-ops-release.json"));
	const findingsWith = (awaiting: Record<string, string>) =>
		caseFindings(some, caseRows(some, []), pins, [], [], awaiting);

	test("fail the check for a listed run with no reason", () => {
		expect(findingsWith({ "se-ops-release": " " })).toContain(
			"se-ops-release: awaits its first record with no reason",
		);
	});

	test("fail the check for a listed run the plan does not declare", () => {
		expect(findingsWith({ "se-ops-release": "x", "se-none": "x" })).toEqual([
			"se-none: awaits a first record but is not a declared run",
		]);
	});

	test("excuse a listed run with a reason and nothing else", () => {
		expect(
			findingsWith({ "se-ops-release": "waits for its guest run" }),
		).toEqual([]);
		expect(findingsWith({})).toEqual([
			"se-ops-release: 0 committed records, not 1",
		]);
	});
});

describe("the operations scripts", () => {
	const UUID = OTHER_UUID;

	// The first guest run of se-ops-release stopped at "step se-action-s printed no
	// marker": the runner waited for se-action-s and the script printed
	// se-action-act-s. The runner must take a step's name from the script's marker.
	test("an action step's name is the marker its script prints", async () => {
		const lib = (await import(
			"../scripts/rebuild/lib/guest-sessions"
		)) as Record<string, unknown>;
		const actionStep = lib.actionStep as ((name: string) => string) | undefined;
		expect(typeof actionStep).toBe("function");
		if (!actionStep) return;
		for (const [name, action] of [
			["act-s", "new_split:right"],
			["act-t", "new_tab"],
			["undo", "undo"],
		] as const) {
			expect(actionFileScript(name, UUID, action)).toContain(
				`echo "marker=${actionStep(name)}"`,
			);
		}
		const runner = readFileSync(
			join(import.meta.dir, "../scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(runner).not.toMatch(/["`]se-action-/);
		expect(runner.match(/this\.g\(\s*actionStep\(/g)?.length).toBe(2);
	});

	// The second guest run stopped at "step se-wait-1 printed no marker", and the
	// kill step had the same fault unreached: se-kill-<label> for a script that
	// prints se-kill-<stage>-<label>.
	test("the wait and kill steps are named by the markers their scripts print", async () => {
		const lib = (await import(
			"../scripts/rebuild/lib/guest-sessions"
		)) as Record<string, unknown>;
		const killStep = lib.killStep as
			| ((stage: string, label: string) => string)
			| undefined;
		const waitStep = lib.waitStep as ((seconds: number) => string) | undefined;
		const waitScript = lib.waitScript as
			| ((seconds: number) => string)
			| undefined;
		expect(typeof killStep).toBe("function");
		expect(typeof waitStep).toBe("function");
		expect(typeof waitScript).toBe("function");
		if (!killStep || !waitStep || !waitScript) return;
		expect(killSessionScript("d", "g1")).toContain(
			`echo "marker=${killStep("g1", "d")}"`,
		);
		for (const seconds of [1, 20, 60]) {
			expect(waitScript(seconds)).toBe(
				`sleep ${seconds}\necho "marker=${waitStep(seconds)}"\n`,
			);
		}
		expect(() => waitScript(0)).toThrow();
		expect(() => waitScript(61)).toThrow();
		const runner = readFileSync(
			join(import.meta.dir, "../scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(runner).not.toMatch(/["`]se-(wait|kill)-/);
		expect(runner).toMatch(/this\.g\(\s*killStep\(stage, label\)/);
		expect(runner).toMatch(
			/this\.g\(\s*waitStep\(seconds\), waitScript\(seconds\)\)/,
		);
	});
	test("the window names and config steps are named by the markers their scripts print", async () => {
		const lib = (await import(
			"../scripts/rebuild/lib/guest-sessions"
		)) as Record<string, unknown>;
		const namesStep = lib.NAMES_FILES_STEP as string | undefined;
		const configSteps = lib.CONFIG_STEPS as
			| { add: string; remove: string }
			| undefined;
		const namesFiles = lib.namesFilesScript as (() => string) | undefined;
		const configLine = lib.configLineScript as
			| ((line: string, on: boolean) => string)
			| undefined;
		expect(typeof namesStep).toBe("string");
		expect(typeof namesFiles).toBe("function");
		expect(typeof configLine).toBe("function");
		if (!namesStep || !configSteps || !namesFiles || !configLine) return;
		expect(namesFiles()).toContain(`echo "marker=${namesStep}"`);
		expect(configLine("no-such-key = 1", true)).toContain(
			`echo "marker=${configSteps.add}"`,
		);
		expect(configLine("no-such-key = 1", false)).toContain(
			`echo "marker=${configSteps.remove}"`,
		);
		const runner = readFileSync(
			join(import.meta.dir, "../scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(runner).not.toMatch(/["`]se-(names|config)-/);
		// The names asks take their step from the ask's own tag, as every ask does.
		expect(runner).toMatch(
			/`se-ask-\$\{tag\}`,\s*askScript\(label, "script", tag,/,
		);
	});
	const parses = (text: string) => {
		const r = spawnSync("/bin/sh", ["-n"], { input: text, encoding: "utf8" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	};
	const scripts = [
		actionFileScript("split-s", UUID, "new_split:right"),
		actionFileScript("tab-t", UUID, "new_tab"),
		actionFileScript("undo", UUID, "undo"),
		closeFileScript("u", UUID),
		findShellScript("open", "s", null, 60, null),
		findShellScript("t4", "l", "l", 60, LONG_HOME),
		killSessionScript("d", "g1"),
		sweepStampScript("g3"),
		reaperPrefsScript(5, 5),
		orphanSessionScript("o"),
		fakeHomeScript(LONG_HOME, ["window-save-state = never"]),
		launchSessionsScript(4, "l", { CFFIXED_USER_HOME: LONG_HOME }),
	];

	// The reaper run starts its orphans before any launch, so no app had made
	// the zmx state folder; a bare test stopped the step with exit 1 and no text.
	test("the orphan makes the state folder its copy would have left, and names a stop", () => {
		const s = orphanSessionScript("o");
		expect(s).not.toContain('test -d "$Z"\n');
		const made = s.indexOf('mkdir -p "$Z"\nchmod 700 "$Z"\n');
		expect(made).toBeGreaterThan(-1);
		expect(made).toBeLessThan(s.indexOf('"$B" run'));
		expect(s).toContain(
			'test -x "$B" || { echo "stopped=the installed app has no zmx"; exit 1; }\n',
		);
	});

	test("parse as sh", () => {
		for (const text of scripts) parses(text);
	});

	test("signal no process by name, send no input event and touch no privacy setting", () => {
		for (const text of scripts)
			expect(text).not.toMatch(
				/pkill|killall|keystroke|key code|System Events|pbcopy|pbpaste|tccutil|TCC\.db|sudo|python/,
			);
	});

	test("send Apple events only from a pane, through a script file", () => {
		for (const text of scripts) expect(text).not.toMatch(/osascript/);
	});

	test("refuse an argument that could leave its quotes", () => {
		const bad = 'a"; x';
		for (const make of [
			() => actionFileScript(bad, UUID, "new_tab"),
			() => actionFileScript("x", bad, "new_tab"),
			() => actionFileScript("x", UUID, "close_all_windows" as "new_tab"),
			() => closeFileScript(bad, UUID),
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
		])
			expect(make).toThrow(/^unsafe /);
	});

	test("a found shell keeps no path, only the run's own folder", () => {
		const kv = (o: Record<string, string>) => new Map(Object.entries(o));
		const at = (pwd: string) =>
			foundOf(
				kv({
					found: "yes",
					pid: "12",
					out_pwd: pwd,
					out_session: "none",
					out_surface: UUID,
					under_app: "yes",
					under_zmx: "no",
					socket: "absent",
					path_bytes: "120",
				}),
			);
		expect(at("/Users/Shared/yen-run/se/work/l").folder).toBe("work/l");
		expect(at("/Users/dev/private").folder).toBe("other");
		expect(at("/Users/dev/private")).toMatchObject({
			found: true,
			pid: 12,
			session: null,
			surface: UUID,
			under_app: true,
			under_zmx: false,
			socket: "absent",
			path_bytes: 120,
		});
		expect(foundOf(kv({ found: "no" })).found).toBe(false);
	});
});
