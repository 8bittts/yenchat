import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	askScript,
	CONFIG_STEPS,
	configLineScript,
	NAMES_AE_SCRIPT,
	NAMES_FILES_STEP,
	NAMES_JS,
	NAMES_SANITIZE_PL,
	NAMES_WL_SCRIPT,
	namesFilesScript,
} from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import { ESS_JUDGES } from "../scripts/rebuild/lib/guest-sessions-ess";
import {
	errorsWindowSeen,
	judge,
	type SessionCaseRecord,
	type WindowReading,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import { windowsOf } from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	AWAITING,
	BAD_CONFIG,
	CONTROL_FAILS,
	ERRORS_TITLE,
	FAMILY_FACTS,
	NAMES_STATES,
	POP_UP_MENU_LEVEL,
	planDigest,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// The window names of the app, read from inside a pane (`_docs/16-rebuild.md`
// → Session contracts and faults in the guest): the probe `se-names-probe`
// records what each way of reading shows, and `se-rollback-names` with its
// control judges the rollback row's Configuration Errors clause.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const PROBE = "se-names-probe";
const RUN = "se-rollback-names";
const CONTROL = "se-rollback-names-control";
const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;
const good = (run: string) =>
	JSON.parse(canonicalJson(simulatedRecord(run, pins))) as SessionCaseRecord;
const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};
const kv = (o: Record<string, string>) => new Map(Object.entries(o));
const UUID = "ABCDEF01-2222-4333-8444-555555555555";

type Change = (r: SessionCaseRecord) => void;

/** Every good record, with one changed and its facts judged again unless the change is to the claim. */
function files(run: string, change: Change, claim = false): CaseFile[] {
	return Object.keys(SESSION_RUNS).map((name) => {
		const r = good(name);
		if (name === run) {
			change(r);
			if (!claim) r.facts = judge(r, planOf(name));
		}
		return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
	});
}
const findingsOf = (run: string, change: Change, claim = false) => {
	const all = files(run, change, claim);
	return caseFindings(all, caseRows(all, []), pins, [], []).map((f) =>
		f.replace(`${SESSIONS_DIR}/${run}.json: `, ""),
	);
};

describe("the window names runs", () => {
	test("are a probe of the candidate and 1.313, and the rollback run with its control", () => {
		const probe = planOf(PROBE);
		expect(probe).toMatchObject({
			family: "names",
			start: "candidate",
			control: false,
		});
		expect(NAMES_STATES.map((s) => [s.app, s.bad])).toEqual([
			["candidate", false],
			["candidate", true],
			["release", true],
			["release", false],
		]);
		expect(probe.panes.map((p) => p.label)).toEqual(
			NAMES_STATES.map((s) => s.label),
		);
		expect([probe.start, ...probe.relaunches.map((r) => r.to)]).toEqual(
			NAMES_STATES.map((s) => s.app),
		);
		expect(probe.config).toContain("window-save-state = never");
		for (const run of [RUN, CONTROL]) {
			const plan = planOf(run);
			expect(plan.family).toBe("rollback");
			// The rollback of se-upgrade: 1.313, the candidate, and 1.313 again, by a quit.
			expect(plan.start).toBe("release");
			expect(plan.relaunches).toEqual(planOf("se-upgrade").relaunches);
			expect(plan.panes).toEqual(planOf("se-upgrade").panes);
			expect(plan.config).toEqual(planOf("se-upgrade").config);
			expect(plan.faults).toEqual([]);
		}
		expect(planOf(RUN).control).toBe(false);
		expect(planOf(RUN).lateConfig).toBeUndefined();
		expect(planOf(CONTROL)).toMatchObject({
			control: true,
			lateConfig: BAD_CONFIG,
		});
		expect(planDigest(planOf(RUN))).not.toBe(planDigest(planOf("se-upgrade")));
	});

	test("judge one fact, which the control breaks, and the probe judges none", () => {
		expect([...FAMILY_FACTS.names]).toEqual([]);
		expect(CONTROL_FAILS.names).toEqual([]);
		expect([...FAMILY_FACTS.rollback]).toEqual(["no-config-errors"]);
		expect(CONTROL_FAILS.rollback).toEqual([["run", "no-config-errors"]]);
	});

	test("have a committed record or wait for their first guest run with a reason, never both", () => {
		for (const run of [PROBE, RUN, CONTROL]) {
			const committed = existsSync(
				join(ROOT, "rebuild/guest/sessions", `${run}.json`),
			);
			expect({ run, awaiting: (AWAITING[run] ?? "").length > 0 }).toEqual({
				run,
				awaiting: !committed,
			});
		}
	});

	test("use a config line both apps reject as an unknown field", () => {
		// `rebuild/guest/cli/fixtures/unknown-key` is rejected by both apps' +validate-config.
		const fixture = readFileSync(
			join(ROOT, "rebuild/guest/cli/fixtures/unknown-key/config.yen"),
			"utf8",
		);
		expect(fixture.split("\n")).toContain(BAD_CONFIG);
		expect(ERRORS_TITLE).toBe("Configuration Errors");
		// NSWindow.Level.popUpMenu, which ConfigurationErrorsController sets.
		expect(POP_UP_MENU_LEVEL).toBe(101);
	});
});

describe("the simulated records", () => {
	test("the probe records every state's reading and judges nothing", () => {
		const r = good(PROBE);
		expect(Object.keys(must(r.windows)).sort()).toEqual(
			NAMES_STATES.map((s) => s.stage).sort(),
		);
		expect(judge(r, planOf(PROBE))).toEqual([]);
		expect(
			(r.config_edits ?? []).map((e) => `${e.line}:${e.on}:${e.count}`),
		).toEqual([`${BAD_CONFIG}:true:1`, `${BAD_CONFIG}:false:0`]);
	});

	test("the contract holds the fact and the control fails it", () => {
		const at = (run: string) =>
			judge(good(run), planOf(run)).map((f) => [
				`${f.session}.${f.stage}.${f.fact}`,
				f.holds,
			]);
		expect(at(RUN)).toEqual([["run.t2.no-config-errors", true]]);
		expect(at(CONTROL)).toEqual([["run.t2.no-config-errors", false]]);
	});

	test("stand with no finding", () => {
		expect(findingsOf(RUN, () => undefined)).toEqual([]);
	});
});

describe("each condition of the Configuration Errors fact", () => {
	const reading = (r: SessionCaseRecord) => must(r.windows?.t2);
	const fact = (r: SessionCaseRecord) =>
		judge(r, planOf(RUN)).find((f) => f.fact === "no-config-errors")?.holds;
	const conditions: [string, Change][] = [
		[
			"the window list was not read",
			(r) => {
				reading(r).server.status = "error";
			},
		],
		[
			"the window list named the window",
			(r) => {
				reading(r).server.windows.push({
					layer: 0,
					onscreen: true,
					size: "480x270",
					name: ERRORS_TITLE,
				});
			},
		],
		[
			"the dictionary named the window",
			(r) => {
				reading(r).dictionary.windows.push({
					name: ERRORS_TITLE,
					panes: [],
					probe: false,
				});
			},
		],
		[
			"a window on screen at the pop-up menu level",
			(r) => {
				reading(r).server.windows.push({
					layer: POP_UP_MENU_LEVEL,
					onscreen: true,
					size: "480x270",
					name: null,
				});
			},
		],
	];
	for (const [name, change] of conditions)
		test(name, () => {
			const r = good(RUN);
			expect(fact(r)).toBe(true);
			change(r);
			expect(fact(r)).toBe(false);
		});

	test("a window at that level that is not on screen is not the errors window", () => {
		const r = good(RUN);
		reading(r).server.windows.push({
			layer: POP_UP_MENU_LEVEL,
			onscreen: false,
			size: "480x270",
			name: null,
		});
		expect(fact(r)).toBe(true);
		expect(errorsWindowSeen(reading(r))).toEqual([]);
	});

	test("names each way the window was seen", () => {
		const r = good(CONTROL);
		expect(errorsWindowSeen(must(r.windows?.t2))).toEqual([
			"the pop-up menu level",
		]);
	});
});

describe("what the check reads of the window names", () => {
	test("a refused or timed-out Apple event is a value of the probe, not a finding", () => {
		for (const status of ["refused", "timeout", "exit-142"])
			expect(
				findingsOf(PROBE, (r) => {
					for (const w of Object.values(must(r.windows))) {
						w.dictionary.status = status;
						w.dictionary.windows = [];
					}
				}),
			).toEqual([]);
	});

	test("a reading the plan does not take, or one that is missing", () => {
		expect(
			findingsOf(PROBE, (r) => {
				const w = must(r.windows);
				w.extra = must(w["c-normal"]);
			}),
		).toContain("the window readings are not the plan's");
		expect(
			findingsOf(
				RUN,
				(r) => {
					const { t1: _, ...rest } = must(r.windows);
					r.windows = rest;
				},
				true,
			),
		).toContain("the window readings are not the plan's");
	});

	test("a bad config line that did not take", () => {
		expect(
			findingsOf(CONTROL, (r) => {
				must(r.config_edits?.[0]).count = 0;
			}),
		).toEqual(["the config edits are not the plan's"]);
	});

	test("a reading beside another process or bundle", () => {
		expect(
			findingsOf(RUN, (r) => {
				must(r.windows?.t2).running_pid = 1;
			}),
		).toEqual([
			"the window reading t2 ran beside another process than launch 3",
		]);
		expect(
			findingsOf(RUN, (r) => {
				must(r.windows?.t2).installed_sha256 = pins.candidate.executable_sha256;
			}),
		).toEqual([
			"the window reading t2 was taken with another bundle than the release",
		]);
	});

	test("the fact of the contract that fails needs a cause", () => {
		expect(
			findingsOf(RUN, (r) => {
				must(r.windows?.t2).server.status = "error";
			}),
		).toEqual([
			expect.stringMatching(/^run\.t2\.no-config-errors fails with no cause: /),
		]);
	});

	test("a control whose errors window was not seen", () => {
		expect(
			findingsOf(CONTROL, (r) => {
				must(r.windows?.t2).server.windows = [];
			}),
		).toEqual(["the control does not fail run no-config-errors"]);
	});
});

describe("the window names scripts", () => {
	const parses = (text: string) => {
		const r = spawnSync("/bin/sh", ["-n"], { input: text, encoding: "utf8" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	};
	const scripts = [
		namesFilesScript(),
		configLineScript(BAD_CONFIG, true),
		configLineScript(BAD_CONFIG, false),
		askScript("a", "script", "c-normal-a-ae", "names-ae"),
		askScript("probe-t2", "script", "t2-probe-t2-wl", "names-wl"),
	];

	test("parse as sh", () => {
		for (const text of scripts) parses(text);
	});

	test("print the marker of their step", () => {
		expect(namesFilesScript()).toContain(`echo "marker=${NAMES_FILES_STEP}"`);
		expect(configLineScript(BAD_CONFIG, true)).toContain(
			`echo "marker=${CONFIG_STEPS.add}"`,
		);
		expect(configLineScript(BAD_CONFIG, false)).toContain(
			`echo "marker=${CONFIG_STEPS.remove}"`,
		);
		const runner = readFileSync(
			join(ROOT, "scripts/rebuild/99-guest-sessions.ts"),
			"utf8",
		);
		expect(runner).not.toMatch(/["`]se-(config|names)-/);
		expect(runner).toMatch(
			/this\.g\(\s*NAMES_FILES_STEP, namesFilesScript\(\)\)/,
		);
		expect(runner).toMatch(
			/this\.g\(\s*on \? CONFIG_STEPS\.add : CONFIG_STEPS\.remove,/,
		);
	});

	test("name the reason before a stop", () => {
		const text = configLineScript(BAD_CONFIG, true);
		expect(text).toContain(
			'echo "stopped=an app runs while the config changes"',
		);
		expect(text).toContain('echo "stopped=the home has no config file"');
		for (const line of text.split("\n").filter((l) => /\bexit 1\b/.test(l)))
			expect(line).toContain("stopped=");
	});

	test("send no input event and touch no privacy setting", () => {
		for (const text of [...scripts, NAMES_AE_SCRIPT, NAMES_WL_SCRIPT, NAMES_JS])
			expect(text).not.toMatch(
				/pkill|killall|keystroke|key code|System Events|pbcopy|pbpaste|tccutil|TCC\.db|sudo|python|AXIsProcessTrustedWithOptions/,
			);
	});

	test("read the window list with no Apple event and no prompt", () => {
		expect(NAMES_JS).toContain("CGWindowListCopyWindowInfo");
		expect(NAMES_JS).toContain("CGPreflightScreenCaptureAccess");
		expect(NAMES_JS).not.toMatch(/Application\(|CGRequestScreenCaptureAccess/);
		expect(NAMES_WL_SCRIPT).not.toMatch(/tell application/);
		expect(NAMES_WL_SCRIPT).toContain("without altering line endings");
	});

	test("ask the app's dictionary under a timeout, and keep a refusal as a value", () => {
		expect(NAMES_AE_SCRIPT).toMatch(/^try\nwith timeout of 12 seconds\n/);
		expect(NAMES_AE_SCRIPT).toContain(
			'on error m number e\nreturn "ae=error " & e',
		);
	});

	const compiles = (language: string, text: string, ext: string) => {
		const dir = mkdtempSync(join(tmpdir(), "yen-312-"));
		const src = join(dir, `s.${ext}`);
		writeFileSync(src, text);
		const r = spawnSync(
			"/usr/bin/osacompile",
			["-l", language, "-o", join(dir, "s.scpt"), src],
			{ encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	};
	test("the window list program compiles as JavaScript and its script as AppleScript", () => {
		compiles("JavaScript", NAMES_JS, "js");
		compiles("AppleScript", NAMES_WL_SCRIPT, "applescript");
	});

	test("a name leaves the guest with no home, user or host", () => {
		const r = spawnSync("/usr/bin/perl", ["-ne", NAMES_SANITIZE_PL], {
			input: [
				"ae=ok",
				"ae_window=1|A B |/Users/dev/work - dev@lima-x",
				"cg_window=0|1|800x600|=caf\u00e9",
			].join("\n"),
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				HOME: "/Users/dev",
				YEN_U: "dev",
				YEN_N: "lima-x",
				YEN_F: "",
			},
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(
			[
				"line_1=ae=ok",
				"line_2=ae_window=1|A B |~/work - <private>@<private>",
				"line_3=cg_window=0|1|800x600|=caf??",
				"",
			].join("\n"),
		);
		// Only the names asks are rewritten; a layout keeps its lines.
		expect(askScript("a", "script", "t0-a", "layout")).not.toContain("YEN_U=");
		expect(askScript("a", "script", "t0-a-ae", "names-ae")).toContain("YEN_U=");
	});

	test("refuse an argument that could leave its quotes", () => {
		expect(() => configLineScript("x = 'y'", true)).toThrow(/^unsafe /);
	});
});

describe("what a window reading keeps", () => {
	const ae = (lines: string[], extra: Record<string, string> = {}) =>
		kv({
			asked: "yes",
			exit: "0",
			installed_sha256: "ab".repeat(32),
			running_pid: "77",
			...Object.fromEntries(lines.map((l, i) => [`line_${i + 1}`, l])),
			...extra,
		});

	test("the dictionary's windows, names and panes, and the probe's window", () => {
		const w: WindowReading = windowsOf(
			ae([
				"ae=ok",
				`ae_window=1|${UUID} |work/a`,
				"ae_window=2|11111111-2222-4333-8444-555555555555 |~",
				"ae_count=2",
			]),
			ae([
				"cg_pid=77",
				"cg_screen=no",
				"cg_ax=no",
				"cg=ok",
				"cg_count=2",
				"cg_window=0|1|800x600|-",
				"cg_window=101|1|480x270|=Configuration Errors",
			]),
			"11111111-2222-4333-8444-555555555555",
		);
		expect(w).toEqual({
			installed_sha256: "ab".repeat(32),
			running_pid: 77,
			dictionary: {
				asked: "yes",
				exit: 0,
				status: "ok",
				windows: [
					{ name: "work/a", panes: [UUID], probe: false },
					{
						name: "~",
						panes: ["11111111-2222-4333-8444-555555555555"],
						probe: true,
					},
				],
			},
			server: {
				asked: "yes",
				exit: 0,
				status: "ok",
				pid: 77,
				screen_capture: "no",
				accessibility: "no",
				windows: [
					{ layer: 0, onscreen: true, size: "800x600", name: null },
					{
						layer: 101,
						onscreen: true,
						size: "480x270",
						name: "Configuration Errors",
					},
				],
			},
		});
	});

	test("a refused, timed-out or unanswered event is a status", () => {
		const status = (lines: string[], extra = {}) =>
			windowsOf(ae(lines, extra), ae(["cg=ok", "cg_count=0"]), null).dictionary
				.status;
		expect(status(["ae=error -1743"])).toBe("refused");
		expect(status(["ae=error -1712"])).toBe("timeout");
		expect(status(["ae=error -600"])).toBe("not-running");
		expect(status(["ae=error -1728"])).toBe("error-1728");
		expect(status([], { exit: "142" })).toBe("exit-142");
		expect(status([], { asked: "timeout", exit: "" })).toBe("no-answer");
		expect(status([])).toBe("no-output");
	});

	test("a name that could hold a private path is not kept", () => {
		const name = (n: string) =>
			windowsOf(ae(["ae=ok", `ae_window=1|${UUID} |${n}`]), ae(["cg=ok"]), null)
				.dictionary.windows[0]?.name;
		expect(name("/Users/Shared/yen-run/se/work/a")).toBe(
			"/Users/Shared/yen-run/se/work/a",
		);
		expect(name("/Users/dev/private")).toBe("<other 18>");
		expect(name("x".repeat(121))).toBe("<other 121>");
	});

	test("a window list that was not read keeps no window", () => {
		const w = windowsOf(ae(["ae=ok"]), ae(["cg=error"]), null);
		expect(w.server).toMatchObject({ status: "error", windows: [] });
	});
});

describe("the rollback row", () => {
	const row = must(ESS_JUDGES["ESS-rollback-after-candidate-state"]);

	test("still waits for the probe, and names the judged run with its control", () => {
		expect(row.waits?.for).toBe("a guest probe of the window names");
		expect(row.waits?.reason).toContain(PROBE);
		expect(row.by).toEqual([
			{
				run: "se-upgrade",
				facts: ["daemon", "shell", "trap", "counter", "client", "layout"],
			},
			{ run: "se-relaunch-control", facts: [] },
			{ run: RUN, facts: ["no-config-errors"] },
			{ run: CONTROL, facts: [] },
		]);
	});
});
