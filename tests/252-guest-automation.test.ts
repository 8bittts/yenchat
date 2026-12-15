import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	AU_DIR,
	AUTO_RUNS,
	filesOf,
	LOOKS,
	RECORDS,
	reported,
	STEPS,
	TERMINALS,
} from "../scripts/rebuild/lib/guest-auto";
import {
	AUTO_DIR,
	AUTO_ROWS,
	type AutoFile,
	type AutoRecord,
	autoFindings,
	autoRows,
	CAUSES,
	type Cause,
	checkAuto,
	FACTS,
	factsOf,
	judgedValues,
	recorded,
	refreshed,
	stopReason,
	valuesOf,
} from "../scripts/rebuild/lib/guest-auto-check";
import {
	ASKED_PL,
	ATTACH_EXP,
	appleScripts,
	appRuns,
	attachJob,
	EVENT_IDS,
	ideJob,
	inputJob,
	inputText,
	NO_SESSION,
	type Places,
	READER_PL,
	SERVING_PL,
	shellFacts,
	stateJob,
	undoJob,
	WRAPPED,
} from "../scripts/rebuild/lib/guest-auto-jobs";
import { RUN_DIR } from "../scripts/rebuild/lib/guest-run";
import { SE_DIR } from "../scripts/rebuild/lib/guest-sessions";
import { simulatedRun } from "./fixtures/automation-sim";
import { PAIR_ROOT, pairPins } from "./fixtures/candidate-pair";

// Shells, AppleScript and cycles in the guest (`_docs/16-rebuild.md`): the
// rules `13-guest-automation.ts --check` judges the records by, each proved by
// records that keep the contract except for the one thing the rule guards, and
// the parts of the guest programs that run without an app.

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const good = new Map(
	Object.entries(RECORDS).map(([name, { run, repeat }]) => [
		name,
		canonicalJson(simulatedRun(run, pins, repeat)),
	]),
);
const scratch: string[] = [];
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-252-"));
	scratch.push(dir);
	return dir;
};
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

type Change = (r: AutoRecord) => void;

/** The good records with the named ones changed; their values are read again unless the change is to the claim itself. */
function changed(
	names: string | string[],
	change: Change,
	claim = false,
): AutoFile[] {
	return [...good].map(([name, text]) => {
		const path = `${AUTO_DIR}/${name}.json`;
		if (![names].flat().includes(name)) return { path, text };
		const r = JSON.parse(text) as AutoRecord;
		change(r);
		if (!claim)
			r.values = valuesOf(
				(AUTO_RUNS[r.id] as (typeof AUTO_RUNS)[string]).family,
				r.seen,
			);
		return { path, text: canonicalJson(r) };
	});
}
const findings = (
	files: AutoFile[],
	causes: Cause[] = CAUSES,
	forbid: string[] = [],
) => autoFindings(files, autoRows(files, causes), pins, forbid, causes);
/** The findings of one changed record, without its path. */
const broken = (run: string, change: Change, claim = false) =>
	findings(changed(run, change, claim)).map((x) =>
		x.replace(`${AUTO_DIR}/${run}.json: `, ""),
	);
const set =
	(step: string, key: string, value: string): Change =>
	(r) => {
		const kv = r.seen[step];
		if (!kv || !(key in kv)) throw new Error(`no ${step} ${key}`);
		kv[key] = value;
	};

const SHELL_RUN = "au-shell-candidate";
/** The first of the three records of the candidate's shell run. */
const SHELL = `${SHELL_RUN}-1`;
const SCRIPT = "au-script-candidate";

/** A look after a relaunch that shows the windows exactly as the undo case saved them. */
const restoredAsSaved =
	(step: string): Change =>
	(r) => {
		const saved = r.seen["au-result-undo"] ?? {};
		r.seen[step] = {
			reach: "yes",
			...Object.fromEntries(
				Object.entries(saved)
					.filter(([k]) => k.startsWith("saved_"))
					.map(([k, v]) => [k.replace("saved_", "seen_"), v]),
			),
		};
	};

describe("the committed records", () => {
	test("stand under the rules: their judgment has no finding", () => {
		const report = checkAuto(ROOT, []);
		expect(report.errors).toEqual([]);
		expect(report.status).toBe(0);
	});
});

describe("records that keep the contract", () => {
	test("have no finding and one row per fact", () => {
		const files = changed("", () => undefined);
		expect(findings(files)).toEqual([]);
		// Three shell runs and one script run of each app.
		expect(autoRows(files).trim().split("\n")).toHaveLength(
			2 * (3 * FACTS.shell.length + FACTS.script.length),
		);
	});

	test("every fact has a control of its own run that differs", () => {
		for (const [name, { run: id }] of Object.entries(RECORDS)) {
			const { family } = AUTO_RUNS[id] as (typeof AUTO_RUNS)[string];
			const r = JSON.parse(good.get(name) ?? "") as AutoRecord;
			for (const x of factsOf(family, judgedValues(r.values, r.seen))) {
				expect(x.control).not.toBe(x.value);
				const named = CAUSES.flatMap((c) => c.fails).some(
					(e) => e.run === id && e.value === x.value && e.got === x.got,
				);
				expect([x.value, x.holds || named, x.control_fails]).toEqual([
					x.value,
					true,
					true,
				]);
			}
		}
	});
});

describe("which records stand", () => {
	test("a missing run, a record of no declared name, and a record of another run", () => {
		const files = changed("", () => undefined);
		expect(findings(files.filter((x) => !x.path.includes(SHELL)))).toContain(
			`${SHELL}: 0 committed records, not 1`,
		);
		const copy = { ...(files[0] as AutoFile), path: `${AUTO_DIR}/again.json` };
		expect(findings([...files, copy])).toContain(
			`${AUTO_DIR}/again.json: not a declared record`,
		);
		const swapped = files.map((x) =>
			x.path.endsWith(`/${SCRIPT}.json`)
				? { ...x, text: good.get(SHELL) ?? "" }
				: x,
		);
		expect(findings(swapped)).toContain(
			`${AUTO_DIR}/${SCRIPT}.json: the record is of ${SHELL_RUN}, not ${SCRIPT}`,
		);
	});

	const standing: [string, Change, string][] = [
		[
			"evidence that was not executed",
			(r) => {
				r.evidence = "source-inspected";
			},
			"the record is not an executed automation run",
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
			"another step list",
			(r) => {
				r.steps_sha256 = "0".repeat(64);
			},
			"the run followed other steps",
		],
		[
			"another release",
			(r) => {
				r.apps.release.dmg_sha256 = "0".repeat(64);
			},
			"not the pinned release",
		],
		[
			"another candidate",
			(r) => {
				if (r.apps.candidate) r.apps.candidate.manifest_sha256 = "0".repeat(64);
			},
			"not the pinned candidate",
		],
		[
			"a candidate run with no candidate",
			(r) => {
				r.apps.candidate = null;
			},
			"not the pinned candidate",
		],
		[
			"a step that did not run",
			(r) => {
				r.steps.pop();
			},
			"the steps are not the plan's",
		],
		[
			"another bundle at the end",
			set("au-closing", "installed_sha256", "0".repeat(64)),
			"another bundle was in place at the end",
		],
		[
			"a peer copy of another app",
			set("au-tools", "peer_exe_sha256", "0".repeat(64)),
			"the peer copy is another app",
		],
		[
			"an app that died before its end",
			set("au-end-4", "ended_by", "died"),
			"au-end-4 ended the app by died, not by quit",
		],
		[
			"a system crash report",
			set("au-closing", "crash_ips", "1"),
			"new crash records: 1 from the system, 0 from YEN",
		],
		[
			"a crash record of YEN",
			set("au-closing", "crash_yencrash", "2"),
			"new crash records: 0 from the system, 2 from YEN",
		],
		[
			"an app that the release's team did not sign",
			set("au-closing", "team", "other"),
			"the release's team did not sign the app: other",
		],
		[
			"the developer tools dialog with no known requester",
			set("au-closing", "installers", "1"),
			"the developer tools dialog opened: asked for by none",
		],
		[
			"a privacy prompt",
			set("se-apple-events", "ae_prompts", "1"),
			"macOS asked a person about Apple events 1 times",
		],
	];
	test.each(standing)("%s", (_, change, finding) => {
		expect(broken(SHELL, change)).toEqual([finding]);
	});

	test("a record counts only for the signed copy", () => {
		const other = pins.builds[1];
		if (!other) throw new Error("no build that was not signed");
		for (const run of [SHELL, SCRIPT])
			expect(
				broken(run, (r) => {
					r.apps.candidate = { ...other };
					for (const [step, key] of [
						["au-closing", "installed_sha256"],
						...(run === SHELL ? [["au-tools", "peer_exe_sha256"]] : []),
					] as [string, string][])
						set(step, key, other.executable_sha256)(r);
				}),
			).toContain("not the pinned candidate");
	});

	test("a candidate run refuses any archive but the signed copy, before it connects", () => {
		const work = temp();
		const tar = join(work, "other.tar");
		writeFileSync(tar, "not the copy");
		for (const name of [SHELL_RUN, SCRIPT]) {
			const r = spawnSync(
				"bun",
				[
					join(ROOT, "scripts/rebuild/13-guest-automation.ts"),
					...["--run", name, "--ssh", "nobody@invalid.invalid"],
					...["--work", work, "--forbid", "a-user,a-host", "--tar", tar],
				],
				{ encoding: "utf8" },
			);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("not the signed copy of the candidate");
		}
	}, 60_000);

	test("a run refuses a repeat it does not have, before it connects", () => {
		const work = temp();
		for (const [name, repeat, most] of [
			[SHELL_RUN, "4", 3],
			[SCRIPT, "2", 1],
		] as const) {
			const r = spawnSync(
				"bun",
				[
					join(ROOT, "scripts/rebuild/13-guest-automation.ts"),
					...["--run", name, "--repeat", repeat],
					...["--ssh", "nobody@invalid.invalid", "--work", work],
					...["--forbid", "a-user,a-host"],
				],
				{ encoding: "utf8" },
			);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(`--repeat of ${name} must be 1 to ${most}`);
		}
	}, 60_000);

	test("who asked for the developer tools stands only for 1.313, with a cause", () => {
		// The app of the second launch asked twice, and a program that the log names once.
		const asked: Change = (r) => {
			const pid = r.seen["se-launch-2"]?.app_pid;
			Object.assign(r.seen["au-closing"] ?? {}, {
				installers: "1",
				asked_1: `git|${pid}|yen`,
				asked_2: `git|${pid}|unknown`,
				asked_3: "git|77|lazygit",
				asked_count: "3",
			});
		};
		const finding =
			"the developer tools dialog opened: asked for by git of lazygit, git of the app";
		const release = "au-script-release";
		expect(broken(SCRIPT, asked)).toContain(finding);
		expect(broken(release, asked)).toContain(finding);
		const cause = (run: string): Cause => ({
			id: "known",
			text: "",
			fails: [
				{
					run,
					value: "developer-tools.asked",
					got: "git of lazygit, git of the app",
				},
			],
			differs: [],
		});
		expect(
			findings(changed(release, asked), [...CAUSES, cause(release)]),
		).toEqual([]);
		expect(
			findings(changed(SCRIPT, asked), [...CAUSES, cause(SCRIPT)]).join("\n"),
		).toContain(finding);
	});

	test("a script that failed, except the quit that ends its own target", () => {
		const failed = (name: string, code: string) =>
			broken(SCRIPT, (r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				kv[`failed_${name}`] = code;
			});
		expect(failed("open", "-10006")).toEqual([
			"the script open failed with -10006 in au-result-undo",
		]);
		expect(failed("quit", "-609")).toEqual([]);
	});

	test("an app the script did not quit", () => {
		expect(
			broken(SCRIPT, set("au-result-undo", "app_after_quit", "alive")),
		).toContain("au-result-undo ended the app by nothing, not by script");
	});

	test("an observation of no step, and a missing one", () => {
		expect(
			broken(SHELL, (r) => {
				r.seen["au-else"] = {};
			}),
		).toEqual(["the observations are not those of the steps"]);
		expect(
			broken(
				SHELL,
				(r) => {
					const { cycle_3: _, ...rest } = r.seen["au-cycles"] ?? {};
					r.seen["au-cycles"] = rest;
				},
				true,
			),
		).toEqual(["the record cannot be judged: au-cycles has no cycle_3"]);
	});

	test("values that are not those of the observations", () => {
		expect(
			broken(
				SHELL,
				(r) => {
					r.values["cycles.before"] = "app yes";
				},
				true,
			),
		).toContain("the values are not those of the observations");
	});

	test("a pane that macOS kept from its app", () => {
		expect(
			broken(
				SCRIPT,
				(r) => {
					r.seen["au-result-events"] = { result: "yes", reach: "blocked" };
				},
				true,
			),
		).toContain("macOS did not let the pane reach the app in au-result-events");
	});

	test("a private token", () => {
		const files = changed(SHELL, (r) => {
			r.boot = { name: "somebody" };
		});
		expect(findings(files, CAUSES, ["somebody"]).length).toBeGreaterThan(0);
		expect(findings(files)).toEqual([]);
	});

	test("stale rows", () => {
		const files = changed("", () => undefined);
		expect(autoFindings(files, "", pins, [])).toEqual([
			`${AUTO_ROWS} is stale`,
		]);
	});
});

describe("the facts", () => {
	const digest = "ab".repeat(32);
	const cases: [string, string, Change, string][] = [
		[
			"a wrapper the integration lacks",
			SHELL,
			set("au-shells-bash", "bash-source.wrappers", "13"),
			"bash-source.wrappers is 13, not 14",
		],
		[
			"a retired command that runs",
			SHELL,
			set("au-shells-zsh", "zsh-auto.retired_exit", "0"),
			"zsh-auto.retired is 4 exit 0, not 4 exit 127",
		],
		[
			"a bundled tool that fails",
			SHELL,
			set("au-shells-bash", "bash-init.tool_btop", `1|${digest}`),
			"bash-init.tools is btop 1, fastfetch 0, lazygit 0, browse 0, not btop 0, fastfetch 0, lazygit 0, browse 0",
		],
		[
			"a folder the prompt did not report",
			SHELL,
			set("au-shells-bash", "bash-source.folder", "not-reported"),
			"bash-source.folder is not-reported, not reported",
		],
		[
			"an untrusted env file that loads",
			SHELL,
			set("au-result-ide", "ide_env-load-untrusted", `0|${digest}|1|0`),
			"ide.env-load-untrusted is exit 0, loaded 1, not exit 1, loaded 0",
		],
		[
			"a pane report for another pane",
			SHELL,
			set("au-result-ide", "pane_inside", "0|0"),
			"pane.inside is exit 0, no pane, not exit 0, its own pane",
		],
		[
			"one window size that was not taken",
			SHELL,
			set("au-result-resize", "size_7", "22x69|36x96"),
			"resize.allowed is some, not every one",
		],
		[
			"an attach served by the installed app",
			SHELL,
			(r) => {
				const kv = r.seen["au-result-attach-peer"] ?? {};
				kv.serve_0 = (kv.serve_0 ?? "").replace("peer", "installed");
			},
			"remote.peer.served-by is installed, peer, not peer",
		],
		[
			"an attach served by another zmx",
			SHELL,
			set("au-result-attach-peer", "serve_0", `peer|${digest}`),
			"remote.peer.served-by is peer, peer with another zmx, not peer",
		],
		[
			"an attach that reached another shell",
			SHELL,
			set("au-result-attach-peer", "say_0", "00000000"),
			"remote.peer.shell is another, not the session's",
		],
		[
			"a reconnect served by the installed app",
			SHELL,
			(r) => {
				const kv = r.seen["au-result-attach-peer"] ?? {};
				kv.serve_3 = (kv.serve_3 ?? "").replace("peer", "installed");
			},
			"remote.peer.served-by is installed, peer, not peer",
		],
		[
			"a cut that cut nothing",
			SHELL,
			set("au-result-attach-peer", "cut_2", "0"),
			"remote.peer.reconnected is some, not every one",
		],
		[
			"a shell that changed across a cut",
			SHELL,
			set("au-result-attach-peer", "say_5", "timeout"),
			"remote.peer.reconnected is some, not every one",
		],
		[
			"another exit status for a host with no YEN",
			SHELL,
			set("au-remote-exits", "exit_not-installed", "1"),
			"remote.exit.not-installed is 1, not 12",
		],
		[
			"a daemon that outlived its pane",
			SHELL,
			set("au-cycles", "cycle_4", "1.0|alive|absent"),
			"cycles.ended is some, not every one",
		],
		[
			"a socket that outlived its pane",
			SHELL,
			set("au-cycles", "cycle_4", "1.0|gone|socket"),
			"cycles.ended is some, not every one",
		],
		[
			"a terminal the app kept",
			SHELL,
			(r: AutoRecord) => {
				const kv = r.seen["au-cycles"] ?? {};
				for (const k of Object.keys(kv))
					if (k.startsWith("after_")) kv[k] = "80.0|2,3,4,5,6,7|7";
				kv["after.terminals"] = "6";
			},
			"cycles.after is app yes, terminals 6, zmx 10, login 5, sockets 5, not one of each per pane",
		],
		[
			"a restart with another shell",
			SHELL,
			set("se-sample-r3", "served.trap_digest", digest),
			"restarts.kept is some, not every one",
		],
		[
			"a restart with no client below the app",
			SHELL,
			set("se-sample-r6", "resize.clients_under_app", "0"),
			"restarts.kept is some, not every one",
		],
		[
			"a process left after the quit",
			SHELL,
			set("au-census-left", "now.zmx", "6"),
			"quit.left is more, not one daemon per session",
		],
		[
			"a load that stopped early",
			SHELL,
			set("au-load-running", "load_age", "9.0"),
			"load.running is stopped, not prints",
		],
		[
			"a blocked action that ran",
			SCRIPT,
			set("au-result-events", "event_action-blocked", "true"),
			"event.action-blocked is true, not error -10000 not-allowlisted",
		],
		[
			"a disabled command that ran",
			SCRIPT,
			set("au-result-events-off", "event_new-window", "0"),
			"event-off.new-window is 0, not error -1743 disabled",
		],
		[
			"a lost line of input",
			SCRIPT,
			set("au-result-input", "read-all.lines", "1999"),
			"input.read-all is 1999 lines, all and in order, not 2000 lines, all and in order",
		],
		[
			"input out of order",
			SCRIPT,
			set("au-result-input", "read-all.sha256", digest),
			"input.read-all is 2000 lines, not the text sent, not 2000 lines, all and in order",
		],
		[
			"an undone tab with a new shell",
			SCRIPT,
			set("au-result-undo", "after_tab", `999|${digest}|socket`),
			"undo.tab is back, other, not back, same shell",
		],
		[
			"an undo that brought no window back",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				kv.undone_3 = (kv.undone_3 ?? "").replace(kv.id_window ?? "", "");
			},
			"undo.window is stays closed, same shell, not back, same shell",
		],
		[
			"a closed pane that kept its session",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				kv.after_late = kv.before_late ?? "";
			},
			"undo.late is stays closed, same shell, not stays closed, ended",
		],
		[
			"an undo that moved a pane",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				[kv.undone_1, kv.undone_2] = [kv.undone_2 ?? "", kv.undone_1 ?? ""];
			},
			"undo.layout is -(tab) -(me quit late pane) + au-tab(window), not as opened",
		],
		[
			"a pane closed before the quit that came back",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				kv.quit_quit = kv.before_quit ?? "";
			},
			"quit.departed is same shell, not ended",
		],
		[
			"a session the quit ended",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-undo"] ?? {};
				kv.quit_pane = kv.quit_quit ?? "";
			},
			"quit.kept is other, same shell, not same shell",
		],
		[
			"a tab name that was not restored",
			"au-script-release",
			(r) => {
				const kv = r.seen["au-result-probe"] ?? {};
				kv.seen_3 = (kv.seen_3 ?? "").replace("au-tab", "");
			},
			"saved.restored is changed, not as saved",
		],
		[
			"another selected tab",
			"au-script-release",
			(r) => {
				const kv = r.seen["au-result-probe"] ?? {};
				kv.seen_3 = (kv.seen_3 ?? "").replace("true", "false");
			},
			"saved.restored is changed, not as saved",
		],
	];
	test.each(cases)("%s", (_, run, change, finding) => {
		expect(broken(run, change)).toContain(finding);
	});

	test("the order of the windows on screen is no difference", () => {
		// Two windows, saved in one order and read in the other.
		const turned: Change = (r) => {
			const saved = r.seen["au-result-undo"] ?? {};
			const kv = r.seen["au-result-probe"] ?? {};
			const back = (line = "", w = "") => line.replace(/^\d+/, w);
			saved.saved_3 = back(saved.saved_3, "2");
			const [a, b, c] = [kv.seen_1, kv.seen_2, kv.seen_3];
			kv.seen_1 = back(c, "1");
			kv.seen_2 = back(a, "2");
			kv.seen_3 = back(b, "2");
		};
		expect(
			broken(SCRIPT, turned).filter((x) => x.includes("restored")),
		).toEqual([]);
	});

	test("no windows at all are not as saved", () => {
		const empty: Change = (r) => {
			for (const [step, key] of [
				["au-result-undo", "saved_count"],
				["au-result-probe", "seen_count"],
			] as const)
				set(step, key, "0")(r);
		};
		expect(broken(SCRIPT, empty)).toContain(
			"saved.restored is nothing, not as saved",
		);
	});
});

describe("the controls", () => {
	const cases: [string, string, Change, string][] = [
		[
			"a bare bash with the wrappers",
			SHELL,
			set("au-shells-bash", "bash-plain.wrappers", "14"),
			"the control of bash-source.wrappers passed: 14",
		],
		[
			"a resize the default config allowed",
			SHELL,
			(r) => {
				set("au-result-resize-off", "size_1", "20x60|20x60")(r);
				set("au-result-resize-off", "size_2", "25x67|25x67")(r);
			},
			"the control of resize.allowed passed: every one",
		],
		[
			"a peer that serves with no YEN_REMOTE_APP",
			SHELL,
			(r) => {
				const kv = r.seen["au-result-attach-direct"] ?? {};
				kv.serve_0 = (kv.serve_0 ?? "").replace("installed", "peer");
			},
			"the control of remote.peer.served-by passed: peer",
		],
		[
			"an ended session that comes back after a cut",
			SHELL,
			(r) => {
				const kv = r.seen["au-result-attach-ended"] ?? {};
				kv.say_1 = kv.say_0 ?? "";
			},
			"the control of remote.peer.reconnected passed: every one",
		],
		[
			"an attach to another session that reaches the same shell",
			SHELL,
			(r) => {
				const kv = r.seen["au-result-attach-ended"] ?? {};
				kv.say_0 = r.seen["au-result-attach-peer"]?.say_0 ?? "";
			},
			"the control of remote.peer.shell passed: the session's",
		],
		[
			"a client after the quit that is not counted",
			SHELL,
			set("au-census-planted", "now.zmx", "5"),
			"the control of quit.left passed: one daemon per session",
		],
		[
			"a killed daemon whose session lives",
			SHELL,
			(r) => {
				const [from, to] = [r.seen["se-sample-r6"], r.seen["se-sample-r7"]];
				if (from && to) Object.assign(to, from);
			},
			"the control of restarts.kept passed: every one",
		],
		[
			"an open pane that counts as ended",
			SHELL,
			set("au-cycles", "cycle_open", "1.0|gone|absent"),
			"the control of cycles.ended passed: every one",
		],
		[
			"a reader with a chunk missing that has all",
			SCRIPT,
			(r) => {
				const kv = r.seen["au-result-input"] ?? {};
				kv["read-cut.lines"] = kv["read-all.lines"] ?? "";
				kv["read-cut.sha256"] = kv["read-all.sha256"] ?? "";
			},
			"the control of input.read-all passed: 2000 lines, all and in order",
		],
		[
			"windows that come back with window-save-state = never",
			SCRIPT,
			restoredAsSaved("au-result-probe-never"),
			"the control of saved.restored passed: as saved",
		],
	];
	test.each(cases)("%s", (_, run, change, finding) => {
		expect(broken(run, change)).toContain(finding);
	});
});

describe("what the first run of 1.313 showed", () => {
	/** The lines of the first `au-script-release`, with its pane identifiers replaced by the model's. */
	const recordedUndo: Change = (r) => {
		const kv = r.seen["au-result-undo"] ?? {};
		const all = [kv.id_me, kv.id_quit, kv.id_late, kv.id_pane].join(" ");
		Object.assign(kv, {
			undone_1: `1|tab||false|${all}`,
			undone_2: `1|tab||false|${kv.id_tab}`,
			undone_3: `1|tab||true|${kv.id_window}`,
			undone_count: "3",
			undo_late: "true",
		});
	};

	const JOINED = "-(me quit late pane) -(tab) -(window)";

	test("1.313's undone window that comes back as a tab is its defect; the candidate brings it back as opened, and a candidate run like 1.313 is a finding", () => {
		expect(broken("au-script-release", recordedUndo).join("\n")).not.toContain(
			"undo.layout is",
		);
		expect(broken(SCRIPT, recordedUndo)).toContain(
			`undo.layout is ${JOINED}, not as opened`,
		);
		const cause = CAUSES.find((c) => c.id === "undone-window-joins-tabs");
		expect(cause?.fails).toEqual([
			{ run: "au-script-release", value: "undo.layout", got: JOINED },
		]);
		expect(
			cause?.differs.map((d) => [d.value, d.release, d.candidate]),
		).toEqual([
			["undo.layout", JOINED, "as opened"],
			[
				"saved.windows",
				"-(me pane) -(tab) au-tab*(window)",
				"-(me pane) -*(tab) + au-tab*(window)",
			],
		]);
	});

	test("a 1.313 run with the fixed layout makes the cause unused", () => {
		const asOpened: Change = (r) => {
			const kv = r.seen["au-result-undo"] ?? {};
			for (const k of Object.keys(kv))
				if (k.startsWith("undone_")) delete kv[k];
			for (const [k, v] of Object.entries(kv))
				if (k.startsWith("opened_")) kv[k.replace("opened", "undone")] = v;
		};
		expect(broken("au-script-release", asOpened)).toContain(
			"cause undone-window-joins-tabs is unused: undo.layout",
		);
	});

	test("1.313's undo that answers true with none due is its defect; the candidate answers false, and a candidate true is a finding", () => {
		expect(broken("au-script-release", () => undefined)).toEqual([]);
		for (const n of ["late"])
			expect(
				broken(SCRIPT, set("au-result-undo", `undo_${n}`, "true")),
			).toContain(`undo.answer.${n} is true, not false`);
		for (const n of ["again", "idle"])
			expect(
				findings(changed(SCRIPT, set("au-result-undo", `undo_${n}`, "true"))),
			).toContain(
				`cause undo-answers-with-none-due is unused: undo.answer.${n}`,
			);
		expect(
			broken("au-script-release", set("au-result-undo", "undo_late", "false")),
		).toContain("cause undo-answers-with-none-due is unused: undo.answer.late");
	});

	test("the fix keeps the undo of a pane, a tab and a window: each answers true on the candidate and the late pane stays closed", () => {
		for (const n of ["pane", "tab", "window"])
			expect(
				findings(changed(SCRIPT, set("au-result-undo", `undo_${n}`, "false"))),
			).toContain(
				`cause undo-answers-with-none-due does not hold: ${SCRIPT} shows undo.answer.${n} false, not true`,
			);
		expect(
			findings(
				changed(SCRIPT, set("au-result-undo", "undo_pane", "false")),
			).filter((x) => x.includes("does not hold")),
		).toHaveLength(1);
		const back: Change = (r) => {
			const kv = r.seen["au-result-undo"] ?? {};
			kv.saved_1 = `${kv.saved_1} ${kv.id_late}`;
		};
		expect(broken(SCRIPT, back).join("\n")).toContain("undo.late is back");
	});

	test("1.313's refused quit request with AppleScript off is its defect; the candidate quits, and a candidate kill is a finding", () => {
		expect(
			broken(SCRIPT, set("au-end-4", "ended_by", "quit-timeout")),
		).toContain("au-end-4 ended the app by quit-timeout, not by quit");
		expect(
			broken("au-script-release", set("au-end-4", "ended_by", "quit")),
		).toContain(
			"cause quit-request-without-applescript is unused: end.au-end-4",
		);
		expect(
			broken("au-script-release", set("au-end-3", "ended_by", "quit-timeout")),
		).toContain("au-end-3 ended the app by quit-timeout, not by quit");
		expect(
			broken("au-script-release", set("au-end-4", "ended_by", "died")),
		).toContain("au-end-4 ended the app by died, not by quit");
	});

	test("the selected tab that both apps drop in the window of the pane that quit is named for the candidate's two-window layout only", () => {
		// The candidate's layout after the fixed undo, restored as both apps restore such a window: its first tab selected.
		expect(broken(SCRIPT, () => undefined)).toEqual([]);
		const cause = CAUSES.find((c) => c.id === "launch-window-first-tab");
		expect(cause?.fails).toEqual([
			{ run: SCRIPT, value: "saved.restored", got: "changed" },
		]);
		expect(cause?.requires).toEqual([
			{
				run: SCRIPT,
				value: "saved.windows",
				want: "-(me pane) -*(tab) + au-tab*(window)",
			},
			{
				run: SCRIPT,
				value: "saved.seen",
				want: "-*(me pane) -(tab) + au-tab*(window)",
			},
		]);
		// Any other restore of that layout on the candidate is a finding.
		const otherTab: Change = (r) => {
			const kv = r.seen["au-result-probe"] ?? {};
			kv.seen_2 = (kv.seen_2 ?? "").replace("|false|", "|true|");
			kv.seen_1 = (kv.seen_1 ?? "").replace("|true|", "|false|");
		};
		expect(findings(changed(SCRIPT, otherTab))).toContain(
			`cause launch-window-first-tab does not hold: ${SCRIPT} shows saved.seen -(me pane) -*(tab) + au-tab*(window), not -*(me pane) -(tab) + au-tab*(window)`,
		);
		// 1.313 restores its own layout as saved, so the same change there is a finding.
		const moved: Change = (r) => {
			const kv = r.seen["au-result-probe"] ?? {};
			const [a = "", b = ""] = [kv.seen_1, kv.seen_3];
			kv.seen_1 = a.replace("|false|", "|true|");
			kv.seen_3 = b.replace("|true|", "|false|");
		};
		expect(broken("au-script-release", moved)).toContain(
			"saved.restored is changed, not as saved",
		);
		// Another saved layout on the candidate is not the one the cause is about.
		const joinedSaved: Change = (r) => {
			const kv = r.seen["au-result-undo"] ?? {};
			kv.saved_2 = kv.saved_2?.replace("|true|", "|false|") ?? "";
		};
		expect(findings(changed(SCRIPT, joinedSaved))).toContain(
			`cause launch-window-first-tab does not hold: ${SCRIPT} shows saved.windows -(me pane) -(tab) + au-tab*(window), not -(me pane) -*(tab) + au-tab*(window)`,
		);
	});

	test("the committed script records show each fixed value on the candidate and the defect value on 1.313", () => {
		const values = (name: string) =>
			(
				JSON.parse(
					readFileSync(join(ROOT, AUTO_DIR, `${name}.json`), "utf8"),
				) as AutoRecord
			).values;
		const release = values("au-script-release");
		const candidate = values(SCRIPT);
		const keys = [
			"undo.layout",
			"undo.answer.late",
			"undo.answer.again",
			"undo.answer.idle",
			"undo.answer.pane",
			"undo.answer.tab",
			"undo.answer.window",
			"undo.late",
		];
		expect(keys.map((k) => [k, release[k], candidate[k]])).toEqual([
			["undo.layout", JOINED, "as opened"],
			["undo.answer.late", "true", "false"],
			["undo.answer.again", "true", "false"],
			["undo.answer.idle", "true", "false"],
			["undo.answer.pane", "true", "true"],
			["undo.answer.tab", "true", "true"],
			["undo.answer.window", "true", "true"],
			["undo.late", "stays closed, ended", "stays closed, ended"],
		]);
	});

	test("a scroll with no y is refused by its number, whoever words the refusal", () => {
		for (const word of ["other", "missing-delta"])
			expect(
				broken(
					SCRIPT,
					set(
						"au-result-events",
						"event_scroll-refused",
						`error -1701 ${word}`,
					),
				).join("\n"),
			).not.toContain("scroll-refused is");
		expect(
			broken(
				SCRIPT,
				set("au-result-events", "event_scroll-refused", "error -1708 other"),
			),
		).toContain("event.scroll-refused is error -1708, not error -1701");
	});

	/** The looks of one count, oldest first; the last one stays to the end. The app's own count agrees with it. */
	const counted =
		(tag: string, ...held: string[]): Change =>
		(r) => {
			const kv = r.seen["au-cycles"] ?? {};
			const last = held.at(-1) ?? "";
			for (let i = 0; i < LOOKS; i++)
				kv[`${tag}_${i + 1}`] = `${12 + 5 * i}.0|${held[i] ?? last}|none`;
			kv[`${tag}.terminals`] = String(last.split(",").length);
		};
	const FIVE = "2,3,4,5,6";
	const SIX = "2,3,4,5,6,7";
	const SEVEN = "2,3,4,5,6,7,8";
	const kept = (n: number) =>
		`app yes, terminals ${n}, zmx 10, login 5, sockets 5, not one of each per pane`;

	test.each(["before", "middle", "after"])(
		"the count %s is the settled one, and a pane the app lets go in time is no leak",
		(tag) => {
			// Every candidate run keeps a pane before the cycles, so that count is tried on 1.313's run that keeps none.
			const run = tag === "before" ? "au-shell-release-1" : SHELL;
			const late = Array.from({ length: LOOKS - 4 }, () => SIX);
			expect(broken(run, counted(tag, SIX, SIX, FIVE))).toEqual([]);
			expect(broken(run, counted(tag, ...late, FIVE))).toEqual([]);
			expect(broken(run, counted(tag, SEVEN))).toContain(
				`cycles.${tag} is ${kept(7)}`,
			);
			expect(broken(run, counted(tag, FIVE, SEVEN))).toContain(
				`cycles.${tag} is ${kept(7)}`,
			);
		},
	);

	test("the quit that does not end the app stands only after the cycles, and only for 1.313", () => {
		const late = (step: string) => set(step, "ended_by", "quit-timeout");
		expect(broken("au-shell-release-1", late("au-end-2"))).toEqual([]);
		// The candidate bounds zmx's output queues, so its missed quit has no cause.
		expect(broken(SHELL, late("au-end-2"))).toContain(
			"au-end-2 ended the app by quit-timeout, not by quit",
		);
		expect(broken(SHELL, late("au-end-4"))).toContain(
			"au-end-4 ended the app by quit-timeout, not by quit",
		);
	});

	test("an extra terminal that a child of the app runs on is a finding in every count", () => {
		expect(broken(SHELL, counted("before", SIX))).toContain(
			`cycles.before is ${kept(6)}`,
		);
		expect(broken(SHELL, counted("middle", SIX))).toContain(
			`cycles.middle is ${kept(6)}`,
		);
		expect(broken(SHELL, counted("after", SIX))).toContain(
			`cycles.after is ${kept(6)}`,
		);
	});

	test("the causes name 1.313's quit timeout after the cycles, and no count", () => {
		// The candidate bounds zmx's output queues (1aeb122c), so only 1.313's
		// unbounded queues with App Nap explain a missed quit; a candidate quit
		// that times out has no cause and is a finding.
		const cause = CAUSES.find((c) => c.id === "unbounded-zmx-queue");
		expect(cause?.fails).toEqual([
			{ run: "au-shell-release", value: "end.au-end-2", got: "quit-timeout" },
		]);
		expect(cause?.differs).toEqual([]);
		expect(cause?.text).toContain("1aeb122c");
		expect(CAUSES.map((c) => c.id)).not.toContain("kept-latest-pane");
		const timeouts = CAUSES.flatMap((c) => c.fails).filter(
			(e) => e.run === "au-shell-candidate" && e.got === "quit-timeout",
		);
		expect(timeouts).toEqual([]);
		expect(CAUSES.map((c) => c.id)).not.toContain("release-kept-after-cycles");
		const counts = CAUSES.flatMap((c) => [...c.fails, ...c.differs]).filter(
			(e) => e.value.startsWith("cycles."),
		);
		expect(counts).toEqual([]);
	});

	test("the middle count holds one set per pane, also beside a closed pane's terminal that the app alone holds", () => {
		// The terminal of a closed cycle pane, held by the app alone and used by none.
		const middle: Change = (r) => {
			const kv = r.seen["au-cycles"] ?? {};
			for (let i = 1; i <= LOOKS; i++)
				kv[`middle_${i}`] = `${12 + 5 * (i - 1)}.0|${SIX}|7`;
			kv["middle.terminals"] = "6";
			kv["middle.kept"] =
				"7: pane 19, session AAAAAAAA-0000-4000-8000-000000000019, opened 90.0, closed 91.5, held by yen 1302 45u, used by none";
		};
		expect(broken(SHELL, middle)).toContain(`cycles.middle is ${kept(6)}`);
	});

	test("1.313's run whose count after the cycles held two closed panes' terminals stands without a cause of its own", () => {
		expect(broken("au-shell-release-3", () => undefined)).toEqual([]);
		const eight = counted("after", "2,3,4,5,6,7,8,9");
		expect(broken("au-shell-release-3", eight)).toContain(
			`cycles.after is ${kept(8)}`,
		);
		const other = (r: AutoRecord) => {
			const kv = r.seen["au-cycles"] ?? {};
			kv["after.kept"] = kv["after.kept"]?.replace("yen 1302", "yen 77") ?? "";
		};
		expect(broken("au-shell-release-3", other)).toContain(
			`cycles.after is ${kept(7)}`,
		);
	});

	test("a count that never settles fails, also when it ends at the right number", () => {
		const never = "cycles.after is never settled, not one of each per pane";
		const late = Array.from({ length: LOOKS - 3 }, () => SIX);
		expect(broken(SHELL, counted("after", ...late, FIVE))).toContain(never);
		// The same number of terminals, but not the same terminals.
		const other = Array.from({ length: LOOKS - 1 }, () => "2,3,4,5,9");
		expect(broken(SHELL, counted("after", ...other, FIVE))).toContain(never);
		// The count after the last look differs from it.
		expect(broken(SHELL, set("au-cycles", "after.terminals", "6"))).toContain(
			never,
		);
	});

	test("the processes and sockets of a settled count are one set per pane too", () => {
		expect(broken(SHELL, set("au-cycles", "after.zmx", "11"))).toContain(
			"cycles.after is app yes, terminals 5, zmx 11, login 5, sockets 5, not one of each per pane",
		);
		expect(broken(SHELL, set("au-cycles", "after.sockets", "6"))).toContain(
			"cycles.after is app yes, terminals 5, zmx 10, login 5, sockets 6, not one of each per pane",
		);
	});
});

describe("a record of an earlier reading", () => {
	test("gets its values again from its observations, and nothing else changes", () => {
		const files = changed(
			SHELL,
			(r) => {
				r.values = { "cycles.after": "as before" };
			},
			true,
		);
		const old = files.find((x) => x.path.includes(SHELL)) as AutoFile;
		expect(findings(files).join("\n")).toContain("the values are not those");
		const now = refreshed(old);
		expect(now.text).toBe(good.get(SHELL) ?? "");
		const { values: _, ...before } = JSON.parse(old.text) as AutoRecord;
		const { values: __, ...after } = JSON.parse(now.text) as AutoRecord;
		expect(after).toEqual(before);
	});
});

describe("every control can pass", () => {
	const shellStep = (label: string) =>
		label === "zsh-auto" ? "au-shells-zsh" : "au-shells-bash";
	/** Give a shell the markers of another one. */
	const asShell =
		(from: string, to: string): Change =>
		(r) => {
			const target = r.seen[shellStep(to)] ?? {};
			for (const [k, v] of Object.entries(r.seen[shellStep(from)] ?? {}))
				if (k.startsWith(`${from}.`)) target[k.replace(from, to)] = v;
		};
	const copy =
		(from: [string, string], to: [string, string]): Change =>
		(r) =>
			set(to[0], to[1], r.seen[from[0]]?.[from[1]] ?? "")(r);
	const [ON, OFF] = ["au-result-events", "au-result-events-off"];
	const ide = (from: string, to: string) =>
		copy(["au-result-ide", from], ["au-result-ide", to]);
	const exit = (code: string, step: string, key = "exit") =>
		set(step, key, code);
	const undo =
		(key: string, f: (kv: Record<string, string>) => string): Change =>
		(r) =>
			set("au-result-undo", key, f(r.seen["au-result-undo"] ?? {}))(r);
	const lines =
		(from: string, to: string): Change =>
		(r) => {
			const kv = r.seen["au-result-undo"] ?? {};
			for (const [k, v] of Object.entries(kv))
				if (k.startsWith(`${from}_`)) kv[k.replace(from, to)] = v;
		};
	const all =
		(...list: Change[]): Change =>
		(r) => {
			for (const f of list) f(r);
		};
	/** What makes each control that is not a shell's or an event's pass. */
	const PASS: Record<string, Change> = {
		"ide.env-load-trusted": ide(
			"ide_env-load-trusted",
			"ide_env-load-untrusted",
		),
		"ide.env-load-untrusted": ide(
			"ide_env-load-untrusted",
			"ide_env-load-trusted",
		),
		"ide.gate-denied": ide("ide_gate-denied", "ide_gate-allowed"),
		"ide.gate-allowed": ide("ide_gate-allowed", "ide_gate-denied"),
		"pane.inside": ide("pane_inside", "pane_outside"),
		"pane.outside": ide("pane_outside", "pane_inside"),
		"resize.allowed": all(
			set("au-result-resize-off", "size_1", "20x60|20x60"),
			set("au-result-resize-off", "size_2", "25x67|25x67"),
		),
		"resize.default": (r) => {
			const kv = r.seen["au-result-resize"] ?? {};
			for (const k of Object.keys(kv))
				if (k.startsWith("size_")) kv[k] = `${kv[k]?.split("|")[0]}|36x96`;
		},
		"remote.peer.served-by": copy(
			["au-result-attach-peer", "serve_0"],
			["au-result-attach-direct", "serve_0"],
		),
		"remote.peer.shell": copy(
			["au-result-attach-peer", "say_0"],
			["au-result-attach-ended", "say_0"],
		),
		"remote.peer.reconnected": copy(
			["au-result-attach-ended", "say_0"],
			["au-result-attach-ended", "say_1"],
		),
		"remote.peer.exit": exit("0", "au-result-attach-gone"),
		"remote.gone.exit": exit("14", "au-result-attach-peer"),
		"remote.ended.exit": exit("14", "au-result-attach-peer"),
		"remote.exit.listed": exit("0", "au-remote-exits", "exit_unreachable"),
		"remote.exit.unreachable": exit("10", "au-remote-exits", "exit_listed"),
		"remote.exit.not-installed": exit("12", "au-remote-exits", "exit_listed"),
		"remote.exit.key-refused": exit("16", "au-remote-exits", "exit_listed"),
		"cycles.ended": set("au-cycles", "cycle_open", "1.0|gone|absent"),
		...Object.fromEntries(
			["before", "middle", "after"].map((tag): [string, Change] => [
				`cycles.${tag}`,
				(r) => {
					// A settled count of one set per pane: the run's own, or the middle one where the run kept a pane before the cycles.
					const kv = r.seen["au-cycles"] ?? {};
					const from = tag === "before" ? "middle" : tag;
					for (const k of Object.keys(kv))
						if (k.startsWith(`${from}.`))
							kv[k.replace(from, "open")] = kv[k] ?? "";
				},
			]),
		),
		"restarts.kept": (r) => {
			Object.assign(r.seen["se-sample-r7"] ?? {}, r.seen["se-sample-r6"]);
		},
		"quit.left": set("au-census-planted", "now.zmx", "5"),
		"load.running": set("au-load-stopped", "load_age", "0.2"),
		"input.read-all": all(
			copy(
				["au-result-input", "read-all.lines"],
				["au-result-input", "read-cut.lines"],
			),
			copy(
				["au-result-input", "read-all.sha256"],
				["au-result-input", "read-cut.sha256"],
			),
		),
		...Object.fromEntries(
			["pane", "tab", "window"].map((n) => [
				`undo.${n}`,
				all(
					lines("opened", "saved"),
					undo("after_late", (kv) => kv.before_late ?? ""),
				),
			]),
		),
		"undo.late": all(
			undo("undone_1", (kv) =>
				(kv.undone_1 ?? "").replace(kv.id_pane ?? "", ""),
			),
			undo(
				"after_pane",
				(kv) => `${kv.before_pane?.split("|")[0]}|gone|absent`,
			),
		),
		"undo.answer.late": undo("undo_pane", () => "false"),
		"undo.layout": lines("opened", "saved"),
		"quit.departed": (r) => {
			for (const n of ["pane", "tab", "window"])
				undo(
					`quit_${n}`,
					(kv) => `${kv[`before_${n}`]?.split("|")[0]}|gone|absent`,
				)(r);
		},
		"quit.kept": undo("quit_quit", (kv) => kv.before_quit ?? ""),
		"saved.restored": restoredAsSaved("au-result-probe-never"),
		"event.no-terminal": set(ON, "event_folder", "error -1728 other"),
	};
	function passing(x: (typeof FACTS)["shell"][number]): Change | undefined {
		const [family = "", id = ""] = x.value.split(".");
		if (PASS[x.value]) return PASS[x.value];
		if (family === "event")
			return copy([ON, `event_${id}`], [OFF, `event_${id}`]);
		if (family === "event-off")
			return copy([OFF, `event_${id}`], [ON, `event_${id}`]);
		if (id === "terminfo")
			return set(shellStep(family), `${family}.terminfo_unset`, "0");
		return asShell(family, x.control.split(".")[0] ?? "");
	}
	for (const [run, family] of [
		[SHELL, "shell"],
		[SCRIPT, "script"],
	] as const)
		test.each(FACTS[family].map((x) => [x.value, x] as const))(
			`${family}: %s`,
			(value, x) => {
				expect(broken(run, passing(x) as Change)).toContain(
					`the control of ${value} passed: ${x.want}`,
				);
			},
		);
});

describe("the two apps", () => {
	test("a difference with no cause", () => {
		expect(
			broken(SHELL, set("au-shells-zsh", "zsh-auto.version", "1.314")),
		).toEqual([
			"zsh-auto.version differs with no cause: 1.313 in 1.313, 1.313 or 1.314 in the candidate",
		]);
	});

	test("the apps are compared by every value that any of their runs showed", () => {
		// Two terminals kept with one named: a candidate value no 1.313 run shows.
		const keepsTwo: Change = (r) => {
			const kv = r.seen["au-cycles"] ?? {};
			for (let i = 1; i <= LOOKS; i++)
				kv[`before_${i}`] = `${i}.0|2,3,4,5,6,7,8|7,8`;
			kv["before.terminals"] = "7";
		};
		const seven = "app yes, terminals 7, zmx 10, login 5, sockets 5";
		const one = "one of each per pane";
		expect(findings(changed(SHELL, keepsTwo))).toContain(
			`cycles.before differs with no cause: ${one} in 1.313, ${seven} or ${one} in the candidate`,
		);
		// The same values in both apps' runs, in another order of runs, are no difference.
		const same = changed([SHELL, "au-shell-release-2"], keepsTwo);
		expect(findings(same).join("\n")).not.toContain("differs");
		// A 1.313 run that holds the remote case's terminal, named, is judged as one set per pane.
		const named = changed("au-shell-release-1", (r) => {
			const kv = r.seen["au-cycles"] ?? {};
			for (let k = 1; k <= LOOKS; k++)
				kv[`before_${k}`] = `${k}.0|2,3,4,5,6,7|7`;
			kv["before.terminals"] = "6";
			kv["before.kept"] =
				"7: pane doomed, session AAAAAAAA-0000-4000-8000-000000000041, opened earlier, closed earlier, held by yen 1302 41u, used by none";
		});
		expect(findings(named).join("\n")).not.toContain("cycles.before");
		expect(findings(named).join("\n")).not.toContain("differs");
	});

	test("a cause stands only for its own values, and only while it is used", () => {
		expect(
			broken(
				SHELL,
				set("au-result-ide", "ide_detect", `0|${"ab".repeat(32)}|0|1`),
			),
		).toEqual([
			"ide.detect.developer-tools differs with no cause: 2 in 1.313, 0 or 1 in the candidate",
			"cause detect-without-tools is unused: ide.detect.developer-tools",
		]);
		const unused: Cause = {
			id: "none",
			text: "",
			fails: [{ run: SHELL_RUN, value: "cycles.ended", got: "some" }],
			differs: [],
		};
		const files = changed("", () => undefined);
		expect(findings(files, [...CAUSES, unused])).toEqual([
			"cause none is unused: cycles.ended",
		]);
		expect(findings(files, [...CAUSES, { ...unused, fails: [] }])).toEqual([
			"cause none names no result",
		]);
	});

	test("a failing fact stands only with a cause that states its value", () => {
		const files = changed(
			SHELL,
			set("au-cycles", "cycle_4", "1.0|alive|absent"),
		);
		const cause = (got: string): Cause => ({
			id: "named",
			text: "",
			fails: [{ run: SHELL_RUN, value: "cycles.ended", got }],
			differs: [
				{
					value: "cycles.ended",
					release: "every one",
					candidate: "every one or some",
				},
			],
		});
		expect(findings(files, [...CAUSES, cause("some")])).toEqual([]);
		expect(findings(files, [...CAUSES, cause("none")]).length).toBe(2);
	});
});

describe("a tree", () => {
	function tree(files: AutoFile[], rows: string): string {
		const root = temp();
		const put = (path: string, text: string) => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		for (const path of [
			"rebuild/reference.json",
			"rebuild/captures/reference-artifact-files.jsonl",
		])
			put(path, readFileSync(join(ROOT, path), "utf8"));
		spawnSync("/bin/cp", ["-R", `${PAIR_ROOT}/rebuild/.`, `${root}/rebuild`]);
		for (const x of files) put(x.path, x.text);
		if (rows) put(AUTO_ROWS, rows);
		return root;
	}

	test("passes with every record and fails with none", () => {
		const files = changed("", () => undefined);
		const held = checkAuto(tree(files, autoRows(files)), []);
		expect([held.errors, held.status]).toEqual([[], 0]);
		expect(held.receipt).toStartWith("RAN|guest-automation|records=8 of 8");
		const none = checkAuto(tree([], ""), []);
		expect(none.status).toBe(1);
		expect(none.receipt).toStartWith("FAIL|guest-automation|records=0 of 8");
	});

	test("names the kept terminals of each settled count of each shell run", () => {
		const files = changed(SHELL, (r) => {
			const kv = r.seen["au-cycles"] ?? {};
			for (let i = 1; i <= LOOKS; i++) {
				kv[`after_${i}`] = `${i}.0|2,3,4,5,6,8,9|8,9`;
				kv[`middle_${i}`] = `${i}.0|2,3,4,5,${i < LOOKS ? 6 : 7}|none`;
			}
			kv["after.terminals"] = "7";
		});
		const { kept } = checkAuto(tree(files, autoRows(files)), []);
		const line = (name: string, before: string, middle = "0", after = "0") =>
			`KEPT|${name}|before=${before} middle=${middle} after=${after}`;
		expect(kept).toEqual([
			line(SHELL, "1", "never", "2"),
			line(`${SHELL_RUN}-2`, "1"),
			line(`${SHELL_RUN}-3`, "1"),
			line("au-shell-release-1", "0"),
			line("au-shell-release-2", "1"),
			line("au-shell-release-3", "1", "0", "2"),
		]);
	});
});

describe("the guest programs", () => {
	const run = (argv: string[], input?: string) => {
		const [file = "", ...rest] = argv;
		const r = spawnSync(file, rest, { input, encoding: "utf8" });
		return { status: r.status, out: r.stdout, err: r.stderr };
	};
	const all = [
		...Object.values(filesOf("shell")),
		...Object.values(filesOf("script")),
		...Object.values(STEPS).flatMap((list) => list.map((s) => s.script)),
	];

	test("each step is a shell program that ends with its own name", () => {
		for (const s of Object.values(STEPS).flat()) {
			expect([s.name, run(["/bin/sh", "-n"], s.script).err]).toEqual([
				s.name,
				"",
			]);
			const inner = s.script.split("YEN_AU_STEP")[1] ?? "";
			expect(run(["/bin/sh", "-n"], inner.slice(2)).err).toBe("");
			expect(inner.trimEnd()).toEndWith(`echo "marker=${s.name}"`);
		}
	});

	test("a step that ends early says where, and what it had printed", () => {
		const dir = temp();
		const step = (text: string) =>
			run(
				["/bin/sh", "-s"],
				reported(`set -e\n${text}\necho "marker=x"\n`, dir),
			);
		const early = [
			step('echo "app_before=yes"; exit 1'),
			step('echo "seen=1"\ntest -S /no/such/socket'),
			step('echo "seen=1"\nf() { grep -q a /dev/null; }\nf'),
		];
		expect(early.map((x) => [x.status, x.out])).toEqual([
			[1, ""],
			[1, ""],
			[1, ""],
		]);
		expect(early[0]?.err).toContain("app_before=yes\nexit 1 in: exit 1");
		expect(early[1]?.err).toContain(
			"seen=1\nexit 1 in: test -S /no/such/socket",
		);
		expect(early[2]?.err).toContain("exit 1 in: grep -q a /dev/null");
		expect(step('echo "a=1"; echo noise >&2')).toEqual({
			status: 0,
			out: "a=1\nmarker=x\n",
			err: "",
		});
		// A program that stays must not hold the step open.
		const began = Date.now();
		expect(step("sleep 20 & echo started").status).toBe(0);
		expect(Date.now() - began).toBeLessThan(10_000);
	}, 30_000);

	const results = Object.values(STEPS)
		.flat()
		.filter((s) => s.name.startsWith("au-result-"));
	test("there is a result step for each job that answers", () => {
		expect(results.length).toBe(13);
	});
	test.each(results.map((s) => [s.name, s] as const))(
		"%s reports a result, and what a job left that gave none",
		(name, s) => {
			const dir = temp();
			mkdirSync(join(dir, "out"));
			const job = name.replace("au-result-", "");
			const script = s.script
				.replaceAll(AU_DIR, dir)
				.replaceAll(RUN_DIR, dir)
				.replace(/-lt \d+ \]; do sleep 1/, "-lt 1 ]; do sleep 1");
			const none = run(["/bin/sh", "-s"], script);
			expect([none.status, none.out]).toEqual([
				0,
				`result=no\nlast_error=none\nmarker=${name}\n`,
			]);
			writeFileSync(
				join(dir, `out/${job}.new`),
				"reach=yes\nfailed_open=-10006\n",
			);
			writeFileSync(
				join(dir, `out/${job}.err`),
				"one\nexecution error: no (-10006)\n",
			);
			expect(run(["/bin/sh", "-s"], script).out).toBe(
				`result=no\npartial_reach=yes\npartial_failed_open=-10006\nlast_error=execution error: no (-10006)\nmarker=${name}\n`,
			);
			writeFileSync(join(dir, `out/${job}.txt`), "a=1\nnoise\n");
			expect(run(["/bin/sh", "-s"], script).out).toBe(
				`result=yes\na=1\nmarker=${name}\n`,
			);
		},
	);

	test("a run stops at a job that gave no result or stopped, with what it saw", () => {
		const kv = (o: Record<string, string>) => new Map(Object.entries(o));
		expect(
			stopReason("au-result-undo", kv({ result: "yes", a: "1" })),
		).toBeNull();
		expect(stopReason("au-cycles", kv({ a: "1" }))).toBeNull();
		expect(
			stopReason(
				"au-result-undo",
				kv({ result: "no", partial_reach: "yes", last_error: "x (-1)" }),
			),
		).toBe(
			"au-result-undo: the job gave no result; partial_reach=yes last_error=x (-1)",
		);
		expect(
			stopReason(
				"au-result-undo",
				kv({ result: "yes", failed_open: "-5", stopped: "no pane for tab" }),
			),
		).toBe("au-result-undo: the job stopped: no pane for tab; failed_open=-5");
		expect(
			stopReason("au-result-events", kv({ result: "yes", reach: "blocked" })),
		).toContain("macOS did not let the pane reach the app");
	});

	test("each terminal the app holds is named by its device, its pane and the processes on both ends", () => {
		const dir = temp();
		const bin = join(dir, "bin");
		mkdirSync(join(dir, "out"));
		mkdirSync(bin);
		writeFileSync(join(dir, "app-pid.txt"), "50\n");
		const head = "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME";
		const open = (who: string, fd: string, device: string, path: string) =>
			`${who} dev ${fd} CHR ${device} 0t0 605 ${path}`;
		const app = [
			open("yen", "9u", "15,2", "/dev/ptmx"),
			open("yen", "12u", "15,14", "/dev/ptmx"),
			open("yen", "13u", "15,14", "/dev/ptmx"),
			open("yen", "15u", "15,7", "/dev/ptmx"),
			open("yen", "16u", "16,3", "/dev/ttys003"),
		].map((x) => x.replace("yen dev", "yen 50 dev"));
		const others = [
			open("zmx\\x20x 61", "4u", "15,7", "/dev/ptmx"),
			open("zmx 62", "4u", "15,8", "/dev/ptmx"),
		];
		const say = (lines: string[]) => `cat <<'X'\n${lines.join("\n")}\nX\n`;
		const tool = (name: string, text: string) =>
			writeFileSync(join(bin, name), `#!/bin/sh\n${text}`, { mode: 0o755 });
		tool(
			"lsof",
			`case "$*" in *"-p 50"*) ${say([head, ...app])};; *) ${say([head, ...app, ...others])};; esac\n`,
		);
		tool(
			"ps",
			`case "$*" in
*"-t ttys007"*) ${say(["  71 /usr/bin/login"])};;
*"-t "*) exit 1 ;;
*args=*) ${say(["   50 ttys002  login zmx attach S-OTHER", "   50 ttys014  login", "   70 ttys014  zmx attach S-ONE", "   88 ttys020  zsh S-ONE"])};;
*) ${say(["   50 ttys002", "   50 ttys014", "   50 ??", "   88 ttys007"])};;
esac\n`,
		);
		const ask = (text: string) =>
			run(
				["/usr/bin/env", `PATH=${bin}:/usr/bin:/bin`, "/bin/sh", "-s"],
				`set -e\n${TERMINALS}\n${text}`
					.replaceAll(AU_DIR, dir)
					.replaceAll(SE_DIR, join(dir, "se"))
					.replaceAll(`${RUN_DIR}/sv`, dir)
					.replace(/app=\$\(cat "[^"]+"\)/g, "app=50"),
			);
		const at = /^\d+\.\d$/;
		const looked = ask("look x");
		expect([looked.status, looked.err]).toEqual([0, ""]);
		const [when = "", ...rest] = looked.out.trim().slice(2).split("|");
		expect(when).toMatch(at);
		// 14 is held twice for one pane, and no pane uses 7.
		expect(rest).toEqual(["2,7,14,14", "7,14"]);
		expect(ask("terminal_of S-ONE").out).toBe("14\n");
		expect(ask("terminal_of S-NONE").out).toBe("none\n");
		const named = ask(
			`echo "7 3 S-THREE 10.0 11.0" >> "${dir}/out/panes.txt"; echo "7 4 S-FOUR 20.0 21.5" >> "${dir}/out/panes.txt"; look x > /dev/null; kept x`,
		);
		expect([named.status, named.err]).toEqual([0, ""]);
		expect(named.out).toBe(
			"x.kept=7: pane 4, session S-FOUR, opened 20.0, closed 21.5, held by yen 50 15u + zmxx20x 61 4u, used by login 71; 14: pane unknown, held by yen 50 12u + yen 50 13u, used by none\n",
		);
		expect(recorded(named.out.trim().slice(7))).toContain("7: pane 4");
		// A pane opened before the cycles has its folder's name and its session.
		for (const [pid, label] of [
			[process.pid, "doomed"],
			[99_999_999, "gone"],
		] as const) {
			const of = join(dir, "se/p", String(pid));
			mkdirSync(of, { recursive: true });
			writeFileSync(join(of, "info.txt"), `pwd=${dir}/se/work/${label}\n`);
			writeFileSync(join(of, "set.txt"), "digest 1 S-ONE scalar\n");
		}
		const before = ask("panes_before");
		expect([before.status, before.err, before.out]).toEqual([
			0,
			"",
			"pane_doomed=14|S-ONE\n",
		]);
		expect(ask("look x > /dev/null; kept x").out).toContain(
			"14: pane doomed, session S-ONE, opened earlier, closed earlier, held by yen 50 12u",
		);
		// With no terminal at all the lists say so.
		tool("lsof", "exit 1\n");
		expect(ask("look x; kept x").out).toMatch(
			/^x=\d+\.\d\|none\|none\nx\.kept=none\n$/,
		);
	});

	test("the panes are named while the session that an attach ends is still open", () => {
		const names = STEPS.shell.map((s) => s.name);
		const order = ["se-open-doomed", "au-panes", "au-open-attach", "au-cycles"];
		expect(names.filter((n) => order.includes(n))).toEqual(order);
	});

	test("a job finds the app it runs below, which pgrep leaves out", () => {
		const dir = temp();
		const exe = join(dir, "Contents/MacOS/yen");
		mkdirSync(dirname(exe), { recursive: true });
		const ask = join(dir, "ask.sh");
		writeFileSync(
			ask,
			`${appRuns({ app: dir })}\napp_runs && echo alive || echo gone\n`,
		);
		// The app's stand-in is the parent of the job's shell.
		const below = `exec -a "${exe}" /bin/bash -c '/bin/sh "${ask}"; :'`;
		expect(run(["/bin/bash", "-c", below]).out).toBe("alive\n");
		expect(run(["/bin/sh", ask]).out).toBe("gone\n");
		for (const family of ["shell", "script"] as const)
			for (const [path, text] of Object.entries(filesOf(family)))
				if (path.includes("/job/")) expect(text).not.toContain("pgrep -x");
	});

	test("a script job stops at the first pane it cannot open", () => {
		const jobs: [string, (p: Places) => string, string][] = [
			["undo", undoJob, "no pane for pane"],
			["input", inputJob, "no pane for read-all"],
		];
		for (const [name, job, why] of jobs) {
			const dir = temp();
			const p = { app: "/a", peer: "", se: dir, au: dir, ssh: "" };
			for (const d of ["as", "out"]) mkdirSync(join(dir, d));
			writeFileSync(join(dir, "as/count.applescript"), "return 1");
			writeFileSync(join(dir, "as/open.applescript"), 'error "no" number -42');
			const began = Date.now();
			run(["/bin/sh", "-c", job(p)]);
			expect(Date.now() - began).toBeLessThan(10_000);
			expect(readFileSync(join(dir, `out/${name}.txt`), "utf8")).toContain(
				`failed_open=-42\nstopped=${why}\n`,
			);
		}
	}, 30_000);

	test("each file has valid syntax", () => {
		const dir = temp();
		const parser: [RegExp, string[]][] = [
			[/\.sh$|stub\//, ["/bin/sh", "-n"]],
			[/\.pl$/, ["/usr/bin/perl", "-c"]],
			[/\.zshrc$/, ["/bin/zsh", "-n"]],
			[/\.bash_profile$/, ["/bin/bash", "-n"]],
		];
		let checked = 0;
		for (const family of ["shell", "script"] as const)
			for (const [path, text] of Object.entries(filesOf(family))) {
				const argv = parser.find(([ok]) => ok.test(path))?.[1];
				if (!argv) continue;
				const file = join(dir, `f${checked++}`);
				writeFileSync(file, text);
				expect([path, run([...argv, file]).status]).toEqual([path, 0]);
			}
		expect(checked).toBeGreaterThan(20);
	});

	test("no program posts an event, reads the clipboard, changes privacy or ends a process by name", () => {
		const banned =
			/System Events|keystroke|key code|CGEvent|pbcopy|pbpaste|the clipboard|tccutil|TCC\.db|csrutil|spctl --|killall|pkill|sudo /;
		for (const text of all) expect(text.match(banned)?.[0]).toBeUndefined();
		// `send key` and the mouse commands appear only in forms the app refuses before it makes an event.
		const sent = new Set(
			all.flatMap(
				(text) => text.match(/«event Ghst(?:SKey|SMBt|SMPs|SMSc)».*/g) ?? [],
			),
		);
		expect(sent.size).toBe(4);
		for (const line of sent)
			expect(line).toMatch(
				/"no-such-key"|"no-such-modifier"|^«event GhstSMSc» given «class GMsX»:1\.0, «class GMsT»/,
			);
	});

	test("the scripts use the dictionary's codes and reach each of its commands", () => {
		const sdef = readFileSync(
			join(ROOT, "yen-terminal/overlays/macos/YEN.sdef"),
			"utf8",
		);
		const p: Places = { app: "/a", peer: "/p", se: "/s", au: "/u", ssh: "/h" };
		const text = Object.values(appleScripts(p)).join("\n");
		const codes = [...sdef.matchAll(/code="([^"]+)"/g)].map((m) => m[1]);
		for (const [, kind, code] of text.matchAll(/«(\w+) (\w+)»/g)) {
			if (code === "utf8") continue;
			const parts =
				kind === "constant" ? [code?.slice(0, 4), code?.slice(4)] : [code];
			for (const part of parts) expect(codes).toContain(part);
		}
		const suite = sdef.slice(0, sdef.indexOf('name="Standard Suite"'));
		const commands = [
			...suite.matchAll(/<command name="[^"]+" code="([^"]+)"/g),
		].map((m) => m[1]);
		expect(commands.length).toBeGreaterThan(14);
		for (const code of commands) expect(text).toContain(`«event ${code}»`);
	});

	/** Run the facts of one shell in a folder of its own, after some definitions. */
	function factsIn(shell: string) {
		const dir = temp();
		const p = { app: "", peer: "", se: dir, au: dir, ssh: "" };
		const work = join(dir, "case");
		for (const d of ["case/sub", "out", "stub"])
			mkdirSync(join(dir, d), { recursive: true });
		const file = join(dir, "facts.sh");
		writeFileSync(file, shellFacts(p));
		const facts = (before: string) => {
			const body = `cd "${work}"; . "${file}"; ${before}; _au_facts; pwd`;
			const flags = shell.endsWith("zsh") ? ["-f"] : [];
			expect(run([shell, ...flags, "-c", body]).out.trim()).toEndWith(
				"/case/sub",
			);
			return readFileSync(join(dir, "out/shell-case.txt"), "utf8");
		};
		return { dir, facts };
	}

	test("a shell's facts tell wrappers from files, in bash and in zsh", () => {
		for (const shell of ["/bin/bash", "/bin/zsh"]) {
			const { facts } = factsIn(shell);
			const bare = facts(":");
			expect(bare).toContain("\nwrappers=0\n");
			expect(bare).toContain("\nretired_exit=none\n");
			expect(bare).toContain("\ntool_btop=none|none\n");
			const own = [...WRAPPED, "y", "_yen_precmd"]
				.map((n) => `${n}() { echo "$*"; }`)
				.join("; ");
			const held = facts(`${own}; chat() { return 127; }`);
			expect(held).toContain("\nwrappers=14\n");
			expect(held).toContain(
				"\nretired=1\nretired_exit=127\ny=yes\nhooks=yes\n",
			);
			expect(held).toContain(`\ntool_btop=0|${sha256("--version\n")}\n`);
		}
	});

	test("each script takes its arguments and reaches its first event", () => {
		const dir = temp();
		const p = { app: "/a", peer: "", se: dir, au: dir, ssh: "" };
		const chunk = join(dir, "chunk.txt");
		writeFileSync(chunk, "one\n");
		const args: Record<string, string[]> = {
			open: ["split", "/work", "id"],
			close: ["split", "id"],
			act: ["undo", "id"],
			name: ["au-tab", "id"],
			input: [chunk, "id"],
		};
		// With osascript itself as the target no event has a handler, so a script stops at its first one.
		const alone = (name: string) => {
			const file = join(dir, `${name}.applescript`);
			const text = appleScripts(p)[name] ?? "";
			writeFileSync(
				file,
				text.replace('tell application "/a"', "tell current application"),
			);
			return run(["/usr/bin/osascript", file, ...(args[name] ?? [])]);
		};
		for (const name of Object.keys(appleScripts(p))) {
			if (name === "quit" || name === "events") continue;
			// -1708 and -1728: no handler and no such object. A name that AppleScript reserves gives -10006 before any event.
			const code = /\((-\d+)\)\s*$/.exec(alone(name).err)?.[1];
			expect([name, ["-1708", "-1728"].includes(code ?? "")]).toEqual([
				name,
				true,
			]);
		}
		const events = alone("events").out.trim().split("\n");
		expect(events.map((l) => l.split("=")[0])).toEqual([
			...EVENT_IDS,
			"active",
		]);
	}, 60_000);

	test("a script job records the error of a script that failed", () => {
		const dir = temp();
		const p = { app: "/a", peer: "", se: dir, au: dir, ssh: "" };
		for (const d of ["as", "out"]) mkdirSync(join(dir, d));
		writeFileSync(join(dir, "as/count.applescript"), "return 1");
		writeFileSync(join(dir, "as/state.applescript"), 'error "no" number -42');
		run(["/bin/sh", "-c", stateJob(p, "probe")]);
		expect(readFileSync(join(dir, "out/probe.txt"), "utf8")).toBe(
			"reach=yes\nfailed_state=-42\nseen_count=0\n",
		);
	});

	test("the log names the program that asked for the developer tools, and its parent by PID", () => {
		// macOS hides both paths in the line (tests/221).
		const line = (who: string, parent: number) =>
			`2026-12-07 19:17:48.335712-0800  localhost ${who}[900]: (libxcselect.dylib) [com.apple.dt.CommandLineTools.installondemand:trace] Command Line Tools installation request from '<private>' (PID 900), parent process '<private>' (parent PID ${parent})`;
		const ask = (text: string) =>
			run(["/usr/bin/perl", "-e", ASKED_PL], text).out;
		expect(ask(`${line("git", 700)}\nother\n${line("python3", 800)}\n`)).toBe(
			"asked_1=git|700|unknown\nasked_2=python3|800|unknown\nasked_count=2\n",
		);
		expect(ask("Timestamp\n")).toBe("asked_count=0\n");
		const log = join(temp(), "log");
		writeFileSync(
			log,
			`#!/bin/sh\necho "2026-12-07 19:17:40.1-0800  localhost lazygit[700]: $*"\n`,
			{ mode: 0o755 },
		);
		expect(
			run(
				["/usr/bin/perl", "-e", ASKED_PL, "2026-12-07 19:17:00", log],
				`${line("git", 700)}\n${line("git", 800)}\n`,
			).out,
		).toBe("asked_1=git|700|lazygit\nasked_2=git|800|unknown\nasked_count=2\n");
	});

	test("a tool that asks for git gets the run's stand-in, so no install dialog opens", () => {
		const { dir, facts } = factsIn("/bin/bash");
		writeFileSync(join(dir, "stub/git"), "#!/bin/sh\necho stand-in\n", {
			mode: 0o755,
		});
		const held = facts("lazygit() { git --version; }");
		expect(held).toContain(`\ntool_lazygit=0|${sha256("stand-in\n")}\n`);
	});

	test("an attach always leaves a result, whatever its helpers do", () => {
		const dir = temp();
		for (const d of ["bin", "out"]) mkdirSync(join(dir, d));
		writeFileSync(join(dir, "bin/attach.exp"), ATTACH_EXP);
		// A session that clears the screen and answers as the pane's shell does, until the detach key.
		const yen = join(dir, "yen");
		writeFileSync(
			yen,
			`#!/usr/bin/perl
$| = 1; system("stty raw -echo"); print "\\e[2J"; my $b = "";
while (sysread(STDIN, my $x, 100)) { $b .= $x; exit 0 if $b =~ /\\x1c/; print "YEN-AU-$1-0123abcd\\r\\n" if $b =~ s/_yen_au_say (\\S+)\\r//; }
`,
			{ mode: 0o755 },
		);
		const attach = (program: string, serving: string) => {
			writeFileSync(join(dir, "bin/serving.sh"), serving);
			const out = join(dir, "out/attach-x");
			rmSync(`${out}.txt`, { force: true });
			run([
				"/usr/bin/expect",
				"-f",
				join(dir, "bin/attach.exp"),
				program,
				"id",
				out,
				"0",
				dir,
				"keep",
			]);
			return readFileSync(`${out}.txt`, "utf8");
		};
		expect(attach(yen, "echo 'peer|ab'; echo warning >&2")).toBe(
			"say_0=0123abcd\nserve_0=peer|ab\nexit=0\n",
		);
		expect(attach(yen, "exit 3")).toBe(
			"say_0=0123abcd\nserve_0=failed\nexit=0\n",
		);
		expect(attach("/usr/bin/false", "echo 'none|none'")).toBe(
			"say_0=ended\nserve_0=none|none\nexit=1\n",
		);
		expect(attach("/no/such/program", "echo 'none|none'")).toContain("error=");
	}, 60_000);

	test("only the peer attaches name the peer copy", () => {
		const dir = temp();
		const p = { app: "/a", peer: "/peer", se: dir, au: dir, ssh: "" };
		for (const d of ["bin", "out"]) mkdirSync(join(dir, d));
		writeFileSync(join(dir, "served.txt"), "id\n");
		writeFileSync(join(dir, "doomed.txt"), "other\n");
		writeFileSync(
			join(dir, "bin/attach.exp"),
			`set f [open [lindex $argv 2] w]
set app none
if {[info exists env(YEN_REMOTE_APP)]} { set app $env(YEN_REMOTE_APP) }
puts $f "$app [lindex $argv 1] [lindex $argv 5]"
close $f
`,
		);
		run(["/bin/sh", "-c", attachJob(p)]);
		const named = (n: string) => readFileSync(join(dir, "out", n), "utf8");
		expect(
			["attach-peer", "attach-direct", "attach-ended", "attach-gone"].map(
				named,
			),
		).toEqual([
			"/peer id keep\n",
			"none id keep\n",
			"/peer other end\n",
			`/peer ${NO_SESSION} keep\n`,
		]);
	});

	test("the ide job reads trust, gates and the pane's report from the CLI", () => {
		const dir = realpathSync(temp());
		const p = { app: `${dir}/app`, peer: "", se: dir, au: dir, ssh: "" };
		for (const d of [
			"out",
			"stub",
			"proj",
			"home",
			"app/Contents/Resources/bin",
		])
			mkdirSync(join(dir, d), { recursive: true });
		writeFileSync(join(dir, "proj/package.json"), '{"name":"fixture"}\n');
		writeFileSync(join(dir, "proj/.env"), "YEN_AU_VALUE=1\n");
		const program = (path: string, text: string) =>
			writeFileSync(join(dir, path), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
		program(
			"app/Contents/Resources/bin/yen",
			`exec "${ROOT}/yen-cli/bin/yen" "$@"`,
		);
		for (const n of ["python3", "git", "swift"])
			program(`stub/${n}`, `echo ${n} >> "${dir}/out/shims.txt"; exit 1`);
		spawnSync("/bin/sh", ["-c", ideJob(p)], {
			env: {
				NODE_ENV: "test",
				HOME: join(dir, "home"),
				PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
				TMPDIR: `${dir}/`,
				YEN_IDE_LSP_SOCKET_DIR: join(dir, "lsp"),
				YEN_SURFACE_ID: "AAAAAAAA-0000-4000-8000-000000000001",
			},
		});
		const lines = new Map(
			readFileSync(join(dir, "out/ide.txt"), "utf8")
				.trim()
				.split("\n")
				.map((l) => l.split("=") as [string, string]),
		);
		const exitAndLoad = (id: string) => {
			const [exit, , loaded, tools] = (lines.get(`ide_${id}`) ?? "").split("|");
			return [exit, loaded, tools];
		};
		expect(exitAndLoad("detect")).toEqual(["0", "0", "0"]);
		expect(exitAndLoad("env-load-untrusted")).toEqual(["1", "0", "0"]);
		expect(exitAndLoad("env-load-trusted")).toEqual(["0", "1", "0"]);
		expect(exitAndLoad("gate-denied")).toEqual(["1", "0", "0"]);
		expect(exitAndLoad("gate-allowed")).toEqual(["0", "0", "0"]);
		expect(lines.get("pane_inside")).toBe("0|1");
		expect(lines.get("pane_outside")).toBe("1|0");
	}, 60_000);

	test("the reader counts the lines it gets up to the end word", () => {
		const read = (text: string) =>
			run(["/usr/bin/perl", "-e", READER_PL], text.replaceAll("\n", "\r")).out;
		expect(read(`${inputText()}END\n`)).toBe(
			`lines=2000\nsha256=${sha256(inputText())}\nended=end\n`,
		);
		expect(read(`${inputText(7)}END\n`)).toStartWith("lines=1900\n");
	});

	test("a session that nothing serves has no serving program", () => {
		expect(
			run([
				"/usr/bin/perl",
				"-e",
				SERVING_PL,
				"00000000-0000-4000-8000-000000000252",
				"1",
				"/p",
				"/a",
				"/s",
			]).out,
		).toBe("none|none\n");
	});

	test("a record keeps no path and no unexpected text", () => {
		expect(recorded("/Users/Shared/x")).toBe("path");
		expect(recorded("2|tab|au-tab|true|A B")).toBe("2|tab|au-tab|true|A B");
		expect(() => recorded("a\u001b[0m")).toThrow("unexpected text");
	});
});

describe("a terminal the app alone holds for a closed pane, before or after the cycles", () => {
	const FIVE = "2,3,4,5,6";
	const SIX = "2,3,4,5,6,7";
	const OPEN = "AAAAAAAA-0000-4000-8000-000000000040";
	const DOOMED = "AAAAAAAA-0000-4000-8000-000000000041";
	const LOAD = "AAAAAAAA-0000-4000-8000-000000000099";
	const extra = (tag: string, n: number) =>
		`cycles.${tag} is app yes, terminals ${n}, zmx 10, login 5, sockets 5, not one of each per pane`;
	const never = (tag: string) =>
		`cycles.${tag} is never settled, not one of each per pane`;
	/** A count whose looks hold `held` with `kept` of them on no child of the app, oldest first, and the settled count's kept text. */
	const count =
		(tag: string, looks: [string, string][], keptText: string): Change =>
		(r) => {
			const kv = r.seen["au-cycles"] ?? {};
			const last = looks.at(-1) as [string, string];
			for (let i = 0; i < LOOKS; i++) {
				const [held, kept] = looks[i] ?? last;
				kv[`${tag}_${i + 1}`] = `${312 + 5 * i}.0|${held}|${kept}`;
			}
			kv[`${tag}.terminals`] = String(last[0].split(",").length);
			kv[`${tag}.kept`] = keptText;
		};
	const entry = (
		m: number,
		pane: string,
		session: string,
		by = "1302",
		on = "none",
	) =>
		`${m}: pane ${pane}, session ${session}, opened 300.0, closed 302.0, held by yen ${by} 45u, used by ${on}`;
	const unsettled = (held: string, kept: string): [string, string][] => [
		...Array.from({ length: LOOKS - 3 }, (): [string, string] => [held, kept]),
		[FIVE, "none"],
	];

	test("an extra terminal stands when the app alone holds it for a closed pane and nothing uses it", () => {
		expect(
			broken(SHELL, count("after", [[SIX, "7"]], entry(7, "open", OPEN))),
		).toEqual([]);
		expect(
			broken(
				"au-shell-release-1",
				count("before", [[SIX, "7"]], entry(7, "doomed", DOOMED)),
			),
		).toEqual([]);
	});

	test("an extra terminal with a user, or held by another process, is a finding", () => {
		expect(broken(SHELL, count("after", [[SIX, "none"]], "none"))).toContain(
			extra("after", 6),
		);
		const used = entry(7, "open", OPEN, "1302", "zsh 4242");
		expect(broken(SHELL, count("after", [[SIX, "7"]], used))).toContain(
			extra("after", 6),
		);
		const other = entry(7, "open", OPEN, "77");
		expect(broken(SHELL, count("after", [[SIX, "7"]], other))).toContain(
			extra("after", 6),
		);
	});

	test("a count that never settled stands only when its looks differ by closed panes' kept terminals alone", () => {
		expect(broken(SHELL, count("after", unsettled(SIX, "7"), "none"))).toEqual(
			[],
		);
		expect(
			broken(SHELL, count("after", unsettled(SIX, "none"), "none")),
		).toContain(never("after"));
		const nine = "2,3,4,5,6,9";
		expect(
			broken(SHELL, count("after", unsettled(nine, "9"), "none")),
		).toContain(never("after"));
	});

	test("a kept terminal of an open pane is a finding", () => {
		const open: Change = (r) => {
			const panes = r.seen["au-panes"] ?? {};
			panes.pane_load = `7|${LOAD}`;
		};
		const settled: Change = (r) => {
			open(r);
			count("after", [[SIX, "7"]], entry(7, "load", LOAD))(r);
		};
		expect(broken(SHELL, settled)).toContain(extra("after", 6));
		const looked: Change = (r) => {
			open(r);
			// No closed pane, the remote case's among them, used that terminal.
			(r.seen["au-panes"] ?? {}).pane_doomed = `9|${DOOMED}`;
			r.seen["au-cycles"] = Object.fromEntries(
				Object.entries(r.seen["au-cycles"] ?? {}).filter(
					([k]) => !/^pane_(?:\d+|open)$/.test(k),
				),
			);
			count("after", unsettled(SIX, "7"), "none")(r);
		};
		expect(broken(SHELL, looked)).toContain(never("after"));
	});
});
