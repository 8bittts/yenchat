import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	collectSessionsScript,
	loopbackScript,
	staleListScript,
} from "../scripts/rebuild/lib/guest-sessions";
import {
	type CaseFile,
	caseFindings,
	caseRows,
} from "../scripts/rebuild/lib/guest-sessions-check";
import {
	judge,
	type SessionCaseRecord,
} from "../scripts/rebuild/lib/guest-sessions-judge";
import {
	loopbackOf,
	staleOf,
} from "../scripts/rebuild/lib/guest-sessions-parse";
import {
	AWAITING,
	CONTROL_FAILS,
	FAMILY_FACTS,
	LOOPBACK_FACTS,
	SESSION_RUNS,
	SESSIONS_DIR,
	type SessionPlan,
} from "../scripts/rebuild/lib/guest-sessions-plan";
import { pairPins } from "./fixtures/candidate-pair";
import { simulatedRecord } from "./fixtures/session-case-sim";

// The loopback SSH fixture in the guest (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, `_docs/09-quality.md` → Loopback SSH
// Peer): the candidate's bundled CLI and zmx against an sshd that the guest's
// user runs on 127.0.0.1, with no sudo, no Remote Login and no relaxed host-key
// check, and a stale socket listed by both apps' CLIs.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const RUN = "se-cli-loopback";
const CONTROL = "se-cli-loopback-control";
const SCRIPT = join(ROOT, "scripts/manual/35-verify-remote-attach-loopback.sh");
const PROBE = join(ROOT, "scripts/manual/35-remote-attach-probe.pl");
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

describe("the loopback runs", () => {
	// The first guest run of se-cli-loopback passed every step and then stopped at
	// "the folder was not collected": the run launches no app, so no step had
	// written the start time the collection reads under `set -e`.
	test("the collection does not need a launch to have written the start time", () => {
		const script = collectSessionsScript();
		const guard = script.indexOf('/t0.txt" || date +%s > "');
		const use = script.indexOf('$(cat "');
		expect(use).toBeGreaterThan(-1);
		expect(guard).toBeGreaterThan(-1);
		expect(guard).toBeLessThan(use);
	});

	test("run the candidate and a control of it", () => {
		expect(planOf(RUN)).toMatchObject({
			family: "loopback",
			start: "candidate",
			control: false,
		});
		expect(planOf(CONTROL)).toMatchObject({
			family: "loopback",
			start: "candidate",
			control: true,
		});
		for (const run of [RUN, CONTROL]) {
			expect(planOf(run).panes).toEqual([]);
			expect(planOf(run).relaunches).toEqual([]);
		}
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

	test("judge the loopback script's checks and the stale socket", () => {
		expect([...FAMILY_FACTS.loopback].sort()).toEqual(
			[...Object.keys(LOOPBACK_FACTS), "stale-not-live", "stale-parity"].sort(),
		);
	});

	test("take each expected exit status from the remote attach contract", () => {
		const want = (label: string) =>
			Object.values(LOOPBACK_FACTS)
				.flat()
				.find((c) => c.label === label)?.expect;
		expect(want("unknown host key under BatchMode")).toBe("11");
		expect(want("changed host key")).toBe("15");
		expect(want("no key signs in without a prompt")).toBe("16");
		expect(want("connection refused")).toBe("10");
		expect(want("YEN not installed on the peer")).toBe("12");
		expect(want("attach to a session the peer does not have")).toBe("14");
	});

	test("hold every fact on a record that keeps the contract", () => {
		expect(judge(good(), planOf(RUN)).filter((f) => !f.holds)).toEqual([]);
	});

	test("the control breaks every fact", () => {
		expect(
			[...new Set(CONTROL_FAILS.loopback.map(([, f]) => f))].sort(),
		).toEqual([...FAMILY_FACTS.loopback].sort());
		expect(
			judge(good(CONTROL), planOf(CONTROL))
				.filter((f) => f.holds)
				.map((f) => f.fact),
		).toEqual([]);
	});
});

describe("each condition of each loopback fact", () => {
	const check =
		(label: string, actual: string): Change =>
		(r) => {
			const c = must(must(r.loopback).checks[label]);
			c.actual = actual;
		};
	const conditions: [string, string, Change][] = [
		[
			"an unknown host key that signs in",
			"failure-classes",
			check("unknown host key under BatchMode", "0"),
		],
		[
			"a changed key that signs in",
			"failure-classes",
			check("changed host key", "0"),
		],
		[
			"a refused key read as unreachable",
			"failure-classes",
			check("no key signs in without a prompt", "10"),
		],
		[
			"a closed port read as a key problem",
			"failure-classes",
			check("connection refused", "16"),
		],
		[
			"a missing peer app read as a listing error",
			"failure-classes",
			check("YEN not installed on the peer", "1"),
		],
		[
			"a RemoteCommand that breaks the listing",
			"user-config",
			check("RemoteCommand in the config", "1"),
		],
		[
			"a forced tty that breaks the listing",
			"user-config",
			check("RequestTTY force in the config", "1"),
		],
		[
			"a forward that breaks the listing",
			"user-config",
			check("a LocalForward that cannot bind", "255"),
		],
		[
			"a jump host that breaks the listing",
			"user-config",
			check("ProxyJump through a jump host", "16"),
		],
		[
			"a jump host that is not on the path",
			"user-config",
			check("control: the jump host is on the path (its key refused)", "0"),
		],
		[
			"a forward that binds",
			"user-config",
			check("control: plain ssh with that LocalForward fails", "0"),
		],
		["a failed listing", "list-detached", check("list", "1")],
		[
			"a session listed as attached",
			"list-detached",
			check("session listed as detached", "attached"),
		],
		[
			"a session not listed",
			"list-detached",
			check("session listed as detached", ""),
		],
		[
			"no reattach after a killed connection",
			"reattach",
			check("reattach after the link is cut (kill)", "1"),
		],
		[
			"no reattach after a stalled connection",
			"reattach",
			check("reattach after the link is cut (stall)", "1"),
		],
		[
			"a failed listing after the cuts",
			"reattach",
			check("list after reconnects", "1"),
		],
		[
			"another start time",
			"reattach",
			check("same session, same start time", "1"),
		],
		[
			"no start time at all",
			"reattach",
			(r) => {
				const c = must(
					must(r.loopback).checks["same session, same start time"],
				);
				c.actual = "";
				c.expected = "";
			},
		],
		[
			"an attach that did not refuse",
			"attach-never-creates",
			check("attach to a session the peer does not have", "0"),
		],
		[
			"an attach that made a socket",
			"attach-never-creates",
			check("the attach created no socket on the peer", "socket"),
		],
		[
			"a check the run never printed",
			"failure-classes",
			(r) => {
				const l = must(r.loopback);
				l.checks = Object.fromEntries(
					Object.entries(l.checks).filter(([k]) => k !== "changed host key"),
				);
			},
		],
		[
			"a stale socket listed as detached",
			"stale-not-live",
			(r) => {
				must(must(r.loopback).stale).candidate.state = "detached";
			},
		],
		[
			"another listing in the candidate",
			"stale-parity",
			(r) => {
				must(must(r.loopback).stale).candidate.output_sha256 = "ab".repeat(32);
			},
		],
		[
			"another exit status in the candidate",
			"stale-parity",
			(r) => {
				must(must(r.loopback).stale).candidate.exit = 2;
			},
		],
		[
			"a socket one listing removed and the other kept",
			"stale-parity",
			(r) => {
				must(must(r.loopback).stale).candidate.socket_after = "socket";
			},
		],
		[
			"a listing that hung past its limit in both apps",
			"stale-parity",
			(r) => {
				const s = must(must(r.loopback).stale);
				s.candidate.exit = 142;
				s.release.exit = 142;
			},
		],
		[
			"no record of the loopback steps",
			"stale-parity",
			(r) => {
				r.loopback = null;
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

describe("the check of the loopback runs", () => {
	const files = (run: string, change: Change): CaseFile[] =>
		Object.keys(SESSION_RUNS).map((name) => {
			const r = good(name);
			if (name === run) {
				change(r);
				r.facts = judge(r, planOf(run));
			}
			return { path: `${SESSIONS_DIR}/${name}.json`, text: canonicalJson(r) };
		});
	const findings = (run: string, change: Change) =>
		caseFindings(
			files(run, change),
			caseRows(files(run, change), []),
			pins,
			[],
			[],
			{},
		)
			.filter((f) => f.startsWith(`${SESSIONS_DIR}/${run}.json: `))
			.map((f) => f.replace(`${SESSIONS_DIR}/${run}.json: `, ""));

	test("needs a cause for a failing fact", () => {
		expect(
			findings(RUN, (r) => {
				must(must(r.loopback).checks["changed host key"]).actual = "0";
			}),
		).toEqual([
			expect.stringMatching(
				/^run\.loopback\.failure-classes fails with no cause: /,
			),
		]);
	});

	test("fails a control fact that holds", () => {
		expect(
			findings(CONTROL, (r) => {
				const s = must(must(r.loopback).stale);
				s.candidate = { ...s.release };
			}),
		).toEqual(
			expect.arrayContaining([
				"the control does not fail run stale-not-live",
				"the control does not fail run stale-parity",
			]),
		);
	});

	test("names the bundle in place", () => {
		expect(
			findings(RUN, (r) => {
				must(r.loopback).installed_sha256 = "cd".repeat(32);
			}),
		).toContain(
			"the loopback was taken with another bundle than the candidate",
		);
	});

	test("needs the loopback steps the plan has", () => {
		expect(
			findings(RUN, (r) => {
				r.loopback = null;
			}),
		).toContain("the loopback steps are not the plan's");
	});
});

describe("the loopback markers", () => {
	const kv = (lines: string[]) =>
		new Map<string, string>([
			["installed_sha256", "ab".repeat(32)],
			["running_pid", "none"],
			["loopback_exit", "1"],
			...lines.map((l, i) => [`l_${i + 1}`, l] as [string, string]),
		]);

	test("keep each check's actual and expected value", () => {
		const got = loopbackOf(
			kv([
				"PASS: changed host key (15)",
				"FAIL: list: expected 0, got 1",
				"PASS: same session, same start time (1734567890)",
				"FAIL: same session, same start time: expected 1734567890, got ",
			]),
		);
		expect(got.exit).toBe(1);
		expect(got.checks["changed host key"]).toEqual({
			actual: "15",
			expected: "15",
		});
		expect(got.checks.list).toEqual({ actual: "1", expected: "0" });
		expect(got.checks["same session, same start time"]).toEqual({
			actual: "",
			expected: "1734567890",
		});
	});

	test("keep no check whose label is not the plan's, and no value that is not a word", () => {
		const got = loopbackOf(
			kv([
				"PASS: something else (0)",
				"FAIL: list: expected 0, got /Users/dev/secret",
			]),
		);
		expect(Object.keys(got.checks)).toEqual(["list"]);
		expect(got.checks.list?.actual).toBe("other");
	});

	test("read each app's listing of the stale socket", () => {
		const got = staleOf(
			new Map([
				["installed_sha256", "ab".repeat(32)],
				["running_pid", "none"],
				["stale_release_exit", "0"],
				["stale_release_state", "absent"],
				["stale_release_sha256", "cd".repeat(32)],
				["stale_release_socket", "absent"],
				["stale_candidate_exit", "0"],
				["stale_candidate_state", "detached"],
				["stale_candidate_sha256", "cd".repeat(32)],
				["stale_candidate_socket", "socket"],
			]),
		);
		expect(got.release).toEqual({
			exit: 0,
			state: "absent",
			output_sha256: "cd".repeat(32),
			socket_after: "absent",
		});
		expect(got.candidate.state).toBe("detached");
	});
});

describe("the loopback scripts", () => {
	const script35 = readFileSync(SCRIPT, "utf8");
	const probe = readFileSync(PROBE, "utf8");

	test("parse as sh, and the loopback script as bash", () => {
		for (const control of [false, true]) {
			for (const text of [
				loopbackScript(control, script35, probe),
				staleListScript(control),
			]) {
				const r = spawnSync("/bin/sh", ["-n"], {
					input: text,
					encoding: "utf8",
				});
				expect(r.stderr).toBe("");
				expect(r.status).toBe(0);
			}
		}
		const r = spawnSync("/bin/bash", ["-n", SCRIPT], { encoding: "utf8" });
		expect(r.status).toBe(0);
	});

	test("run the candidate's bundled CLI and zmx, and pass --control only in the control", () => {
		const run = loopbackScript(false, script35, probe);
		const control = loopbackScript(true, script35, probe);
		expect(run).toContain("YEN_LOOPBACK_CLI=");
		expect(run).toContain("YEN_LOOPBACK_ZMX=");
		expect(run).not.toContain('loopback.sh" --control');
		expect(control).toContain('loopback.sh" --control');
	});

	test("use no sudo, no system ssh setting, no relaxed host-key check and no process name", () => {
		for (const text of [
			loopbackScript(true, script35, probe),
			staleListScript(true),
			script35,
		])
			expect(text).not.toMatch(
				/sudo|systemsetup|launchctl|StrictHostKeyChecking|pkill|killall|pgrep -f|python/,
			);
	});

	test("let the loopback script take the CLI and zmx from the environment and keep the checkout as the default", () => {
		expect(script35).toContain(
			'yen="${YEN_LOOPBACK_CLI:-$repo/yen-cli/bin/yen}"',
		);
		expect(script35).toContain(
			'zmx="${YEN_LOOPBACK_ZMX:-$repo/yen-terminal/customizations/vendor/zmx/zmx}"',
		);
	});

	test("give the control the trusted key for the unknown host, the refusing jump host, no session and a live session under the missing id", () => {
		expect(script35).toMatch(/--control\)/);
		expect(script35).toContain(
			'check "attach to a session the peer does not have" 14',
		);
		expect(script35).toContain(
			'check "the attach created no socket on the peer" absent',
		);
	});

	test("refuse a script text that holds its heredoc tag", () => {
		expect(() =>
			loopbackScript(false, "echo 'YEN_35'\nYEN_35\n", probe),
		).toThrow(/^unsafe /);
	});
});
