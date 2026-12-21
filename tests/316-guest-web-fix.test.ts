import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	readWebFixRecords,
	releaseDmg,
	webFixFindingsOf,
} from "../scripts/rebuild/113-guest-web-fix";
import { TRIGGERS_PL } from "../scripts/rebuild/lib/guest-run";
import {
	COMMAND_MARKERS,
	INSTALLER,
	judgeWebFix,
	type WebFixRecord,
	WF_ANSWERS,
	WF_COMMANDS,
	WF_DIR,
	WF_FACTS,
	WF_RECORDS,
	WF_RUNS,
	WF_URL,
	webFixFindings,
	webFixSteps,
	webJob,
	zshrc,
} from "../scripts/rebuild/lib/guest-web-fix";

// The Phase 6 item "Prove the yen web fix in a guest without the Command Line
// Tools": the candidate's `yen web status` and `yen web open` answer, a
// rejected answer leaves no file in /tmp, and no install window opens, in a
// guest where /usr/bin/python3 is the developer-tools stub. The control is the
// 1.313 release in the same guest: its CLI reads the answer with python3, so
// the stub opens the install window and the CLI ends before it deletes the
// answer file. Every candidate fact must hold and every control fact fail.

const ROOT = join(import.meta.dir, "..");
const COMMIT = "abc1234";
const CANDIDATE = WF_RUNS["wf-candidate"];
const CONTROL = WF_RUNS["wf-control"];
const ACK = `acknowledged_executable=${CANDIDATE?.target}`;
const NOTE =
	"xcode-select: note: No developer tools were found, requesting install.";
const RELEASE = {
	url: "https://example.com/yen-1313.dmg",
	sha256: "1".repeat(64),
};
const APP_SHA = "2".repeat(64);

const TOOLS: Record<string, string> = {
	yen_before: "absent",
	developer_tools: "absent",
	real_python: "absent",
	python3_shim: "yes",
	shims_named: "6",
	plutil_shim: "no",
	osascript_shim: "no",
	python3_path: "/usr/bin/python3",
	answers_before: "0",
	installer_before: "0",
	config_lines: "3",
	marker: "wf-tools",
};

/** One command's markers as COMMAND_MARKERS prints them. */
const command = (
	name: string,
	exit: string,
	out: string[],
	err: string[],
	start: number,
	left: string,
): Record<string, string> => ({
	[`cmd_${name}_exit`]: exit,
	[`cmd_${name}_start`]: start.toFixed(1),
	[`cmd_${name}_end`]: (start + 0.4).toFixed(1),
	[`cmd_${name}_left`]: left,
	[`cmd_${name}_out1`]: out[0] ?? "",
	[`cmd_${name}_out2`]: out[1] ?? "",
	[`cmd_${name}_out_lines`]: String(out.length),
	[`cmd_${name}_err1`]: err[0] ?? "",
	[`cmd_${name}_err_lines`]: String(err.length),
});

const WATCH_COMMON = {
	installer_before: "0",
	apps_before: "0",
	app_pid_recorded: "yes",
	web_done: "yes",
	apps_during: "1",
	app_alive: "yes",
	pane_ran: "yes",
	pane_python3: "/usr/bin/python3",
	pane_surface: "set",
	commands: "4",
	poll_first: "0.0",
	poll_last: "40.0",
	poll_samples: "380",
	log_exit: "0",
	marker: "wf-watch",
};

const CANDIDATE_WATCH: Record<string, string> = {
	...WATCH_COMMON,
	...command("status-before", "0", [WF_ANSWERS.closed, ACK], [], 15, "0"),
	...command("open", "0", [WF_ANSWERS.opened], [], 17, "0"),
	...command("status-after", "0", [WF_ANSWERS.open, ACK], [], 19, "0"),
	...command("rejected", "2", [], [WF_ANSWERS.rejected], 21, "0"),
	answers_after: "0",
	triggers: "0",
	xcselect_requests: "0",
	xcselect_from_app: "0",
	installer_after: "0",
};

const CONTROL_WATCH: Record<string, string> = {
	...WATCH_COMMON,
	...command("status-before", "1", [], [NOTE], 15, "1"),
	...command("open", "1", [], [NOTE], 17, "2"),
	...command("status-after", "1", [], [NOTE], 19, "3"),
	...command("rejected", "1", [], [NOTE], 21, "4"),
	answers_after: "4",
	trigger_1: "15.2|python3|bash<bash<sh<zsh<login<yen|yes",
	trigger_2: `15.4|${INSTALLER}|none|no`,
	triggers: "2",
	xcselect_requests: "4",
	xcselect_from_app: "0",
	installer_after: "1",
};

const record = (
	id: "wf-candidate" | "wf-control",
	watch: Record<string, string> = {},
	over: Partial<WebFixRecord> = {},
): WebFixRecord => {
	const control = id === "wf-control";
	return {
		id,
		control,
		app: control
			? { commit: "", version: "1.313", exe_sha256: "3".repeat(64) }
			: {
					commit: `${COMMIT}${"0".repeat(33)}`,
					version: "2.000",
					exe_sha256: "4".repeat(64),
				},
		steps: {
			"wf-tools": { ...TOOLS },
			...(control
				? {
						"wf-install": {
							dmg_sha256: "verified",
							codesign: "verified",
							bundle_id: "com.yenchat.yen",
							version: "1.313",
							marker: "wf-install",
						},
					}
				: {
						"wf-app": {
							verify_id: "com.yenchat.yenverify",
							verify_commit: `${COMMIT}${"0".repeat(33)}`,
							marker: "wf-app",
						},
					}),
			"wf-watch": { ...(control ? CONTROL_WATCH : CANDIDATE_WATCH), ...watch },
			"wf-end": {
				ended: "yes",
				installer_end: control ? "1" : "0",
				marker: "wf-end",
			},
		},
		guest: { cleanup: { deleted: true } },
		...over,
	};
};
const holds = (r: WebFixRecord) =>
	Object.fromEntries(judgeWebFix(r).map((f) => [f.fact, f.holds]));
const allFacts = (value: boolean) =>
	Object.fromEntries(WF_FACTS.map((f) => [f, value]));

describe("the web-fix runs", () => {
	test("run the candidate's copy and the 1.313 release, and keep their records apart", () => {
		expect(Object.keys(WF_RUNS)).toEqual(["wf-candidate", "wf-control"]);
		expect(CANDIDATE).toMatchObject({
			control: false,
			exe: "yenverify",
			domain: "com.yenchat.yenverify",
			target: `${WF_DIR}/apps/YENVerify.app/Contents/MacOS/yenverify`,
		});
		expect(CONTROL).toMatchObject({
			control: true,
			app: "/Applications/YEN.app",
			exe: "yen",
			domain: "com.yenchat.yen",
			target: "",
		});
		expect(WF_RECORDS).toBe("rebuild/guest/web-fix");
	});

	test("drive status, open, status and a rejected back, with a loopback URL", () => {
		expect(WF_COMMANDS).toEqual([
			{ name: "status-before", args: "status" },
			{ name: "open", args: `open ${WF_URL}` },
			{ name: "status-after", args: "status" },
			{ name: "rejected", args: "back --split" },
		]);
		expect(WF_URL.startsWith("http://127.0.0.1:")).toBe(true);
	});

	test("the control installs the pinned 1.313 DMG", () => {
		expect(releaseDmg(ROOT)).toMatchObject({ version: "1.313" });
		expect(releaseDmg(ROOT).url).toEndWith("/v1.313/yen-1313.dmg");
	});
});

describe("the judgment", () => {
	test("the candidate holds every fact and stands", () => {
		const r = record("wf-candidate");
		expect(holds(r)).toEqual(allFacts(true));
		expect(webFixFindings(r, COMMIT)).toEqual([]);
	});

	test("the control fails every fact and stands", () => {
		const r = record("wf-control");
		expect(holds(r)).toEqual(allFacts(false));
		expect(webFixFindings(r, COMMIT)).toEqual([]);
	});

	test("a control fact that holds is a finding", () => {
		const r = record("wf-control", {
			...command("status-before", "0", [WF_ANSWERS.closed], [], 15, "0"),
		});
		expect(holds(r)["status-answers"]).toBe(true);
		expect(webFixFindings(r, COMMIT)).toEqual([
			expect.stringContaining("wf-control: control fact status-answers holds"),
		]);
	});

	test("a candidate fact that fails is a finding", () => {
		const r = record("wf-candidate", {
			...command("rejected", "2", [], [WF_ANSWERS.rejected], 21, "1"),
			answers_after: "1",
		});
		expect(holds(r)).toEqual({
			...allFacts(true),
			"no-answer-file-left": false,
		});
		expect(webFixFindings(r, COMMIT)).toEqual([
			expect.stringContaining("wf-candidate: fact no-answer-file-left fails"),
		]);
	});

	test("an answer file left after any one command, at the end, or a missing command fails no-answer-file-left", () => {
		for (const over of [
			{ "cmd_status-before_left": "1" },
			{ cmd_open_left: "1" },
			{ cmd_rejected_left: "1" },
			{ cmd_rejected_left: "" },
			{ answers_after: "1" },
			{ commands: "3" },
		])
			expect({
				over,
				holds: holds(record("wf-candidate", over))["no-answer-file-left"],
			}).toEqual({ over, holds: false });
	});

	test("a control python3 that is not under the app does not stand", () => {
		const r = record("wf-control", {
			trigger_1: "15.2|python3|bash<sh|no",
		});
		expect(webFixFindings(r, COMMIT)).toEqual([
			"wf-control: the control's CLI did not start python3 and the install window after its first command",
		]);
	});

	test("status needs the documented state and the copy's own executable", () => {
		for (const out of [
			[WF_ANSWERS.open, ACK],
			[WF_ANSWERS.closed],
			[
				WF_ANSWERS.closed,
				"acknowledged_executable=/Applications/YEN.app/Contents/MacOS/yen",
			],
			[WF_ANSWERS.closed, ACK, "extra"],
		])
			expect({
				out,
				holds: holds(
					record(
						"wf-candidate",
						command("status-before", "0", out, [], 15, "0"),
					),
				)["status-answers"],
			}).toEqual({ out, holds: false });
		expect(
			holds(
				record(
					"wf-candidate",
					command("status-before", "1", [WF_ANSWERS.closed, ACK], [], 15, "0"),
				),
			)["status-answers"],
		).toBe(false);
	});

	test("open needs its answer and a status that sees the window", () => {
		expect(
			holds(record("wf-candidate", command("open", "0", [], [], 17, "0")))[
				"open-answers"
			],
		).toBe(false);
		expect(
			holds(
				record(
					"wf-candidate",
					command("status-after", "0", [WF_ANSWERS.closed, ACK], [], 19, "0"),
				),
			)["open-answers"],
		).toBe(false);
	});

	test("the rejected back needs exit 2 and the app's message on standard error", () => {
		for (const [exit, err] of [
			["1", [WF_ANSWERS.rejected]],
			["2", ["yen web: command was rejected"]],
			["2", [WF_ANSWERS.rejected, NOTE]],
		] as const)
			expect(
				holds(
					record(
						"wf-candidate",
						command("rejected", exit, [], [...err], 21, "0"),
					),
				)["rejected-answers"],
			).toBe(false);
	});

	test("silence counts only from a poll that covers the commands and a log that was read", () => {
		for (const over of [
			{ poll_samples: "20" },
			{ poll_first: "16.0" },
			{ poll_last: "20.0" },
			{ poll_first: "" },
			{ log_exit: "1" },
			{ xcselect_requests: "" },
			{ installer_after: "1" },
			{ trigger_1: "30.0|git|bash<zsh|no", triggers: "1" },
		])
			expect({
				over,
				holds: holds(record("wf-candidate", over))["no-install-window"],
			}).toEqual({ over, holds: false });
		const end = record("wf-candidate");
		(end.steps["wf-end"] as Record<string, string>).installer_end = "1";
		expect(holds(end)["no-install-window"]).toBe(false);
	});

	test("a control whose install window did not come from its CLI after the first command does not stand", () => {
		const early = record("wf-control", {
			trigger_2: `3.0|${INSTALLER}|none|no`,
		});
		expect(webFixFindings(early, COMMIT)).toContain(
			"wf-control: a shim or the install window started before the first command",
		);
		const noPython = record("wf-control", {
			trigger_1: `15.4|${INSTALLER}|none|no`,
			trigger_2: `15.6|${INSTALLER}|none|no`,
		});
		expect(webFixFindings(noPython, COMMIT)).toContain(
			"wf-control: the control's CLI did not start python3 and the install window after its first command",
		);
	});

	test("a record stands only in a guest without the tools, with the shim, one YEN, a finished job and a deleted clone", () => {
		const cases: [string, (r: WebFixRecord) => void][] = [
			[
				"the guest has the developer tools",
				(r) => {
					(r.steps["wf-tools"] as Record<string, string>).developer_tools =
						"present";
				},
			],
			[
				"/usr/bin/python3 is not the developer-tools shim",
				(r) => {
					(r.steps["wf-tools"] as Record<string, string>).python3_shim = "no";
				},
			],
			[
				"plutil or osascript is the shim",
				(r) => {
					(r.steps["wf-tools"] as Record<string, string>).plutil_shim = "yes";
				},
			],
			[
				"an answer file or the install window was there before the run",
				(r) => {
					(r.steps["wf-tools"] as Record<string, string>).answers_before = "1";
				},
			],
			[
				"another YEN ran beside the app",
				(r) => {
					(r.steps["wf-watch"] as Record<string, string>).apps_during = "2";
				},
			],
			[
				"the job did not finish",
				(r) => {
					(r.steps["wf-watch"] as Record<string, string>).web_done = "no";
				},
			],
			[
				"the pane did not run the job with the system python3 first on its PATH",
				(r) => {
					(r.steps["wf-watch"] as Record<string, string>).pane_python3 =
						"/opt/homebrew/bin/python3";
				},
			],
			[
				"open has no exit or ran past its limit",
				(r) => {
					(r.steps["wf-watch"] as Record<string, string>).cmd_open_exit = "142";
				},
			],
			[
				"the app did not end by SIGTERM",
				(r) => {
					(r.steps["wf-end"] as Record<string, string>).ended = "no";
				},
			],
			[
				"the clone was not deleted",
				(r) => {
					r.guest = { cleanup: { deleted: false } };
				},
			],
		];
		for (const id of ["wf-candidate", "wf-control"] as const)
			for (const [finding, edit] of cases) {
				const r = record(id);
				edit(r);
				expect({
					id,
					finding,
					found: webFixFindings(r, COMMIT).includes(`${id}: ${finding}`),
				}).toEqual({ id, finding, found: true });
			}
		expect(webFixFindings(record("wf-candidate"), "def5678")).toContain(
			`wf-candidate: the copy carries commit ${COMMIT}${"0".repeat(33)}, not def5678`,
		);
		const wrong = record("wf-control");
		(wrong.steps["wf-install"] as Record<string, string>).version = "1.312";
		expect(webFixFindings(wrong, COMMIT)).toContain(
			"wf-control: the control is not the verified 1.313 release",
		);
	});
});

describe("the guest steps", () => {
	const steps = (id: string) => webFixSteps(id, APP_SHA, RELEASE);

	test("run tools, the copy or the release, the watch and the end, in order", () => {
		expect(steps("wf-candidate").map((s) => s.name)).toEqual([
			"wf-tools",
			"wf-app",
			"wf-watch",
			"wf-end",
		]);
		expect(steps("wf-control").map((s) => s.name)).toEqual([
			"wf-tools",
			"wf-install",
			"wf-watch",
			"wf-end",
		]);
	});

	test("each step parses as sh, prints its own marker last, and names its reason before any exit", () => {
		for (const id of Object.keys(WF_RUNS))
			for (const s of steps(id)) {
				const sh = spawnSync("/bin/sh", ["-n"], {
					input: s.script,
					encoding: "utf8",
				});
				expect({ id, step: s.name, status: sh.status }).toEqual({
					id,
					step: s.name,
					status: 0,
				});
				expect(s.script.trimEnd().endsWith(`echo "marker=${s.name}"`)).toBe(
					true,
				);
				expect(s.script.match(/marker=/g)?.length).toBe(1);
				expect(s.script).not.toContain("set -e");
				// The one exit is the stop function's, after its stopped= line.
				expect(s.script.match(/\bexit\b/g)).toEqual(["exit"]);
				expect(s.script.startsWith('stop() { : > "')).toBe(true);
				expect(s.script).toContain('echo "stopped=$1"; exit 1; }');
				for (const reason of s.script.matchAll(/\bstop ([^;\n]*)/g))
					expect(reason[1]).toMatch(/^[a-z0-9-]+$/);
			}
	});

	test("answer no prompt, send no Apple event, kill nothing by name and change no grant", () => {
		for (const id of Object.keys(WF_RUNS))
			for (const s of steps(id))
				for (const banned of [
					"tccutil",
					"TCC.db",
					"tell application",
					"System Events",
					"StrictHostKeyChecking",
					"sudo",
					"pkill",
					"killall",
					"pgrep -f",
					"osascript -",
					"PATH=",
					"sysadminctl",
					"dscl",
				])
					expect({
						id,
						step: s.name,
						banned,
						found: s.script.includes(banned),
					}).toEqual({
						id,
						step: s.name,
						banned,
						found: false,
					});
	});

	test("never run python3: it is only digested, looked up, file-tested or named", () => {
		const allowed = [
			/shasum -a 256 \/usr\/bin\/python3 /,
			/for t in git python3 /,
			/command -v python3/,
			/\[ -x [^\]]*\/python3 \]/,
			/echo "python3_shim=yes"; else echo "python3_shim=no"; fi$/,
			/^SHIMS="[a-z0-9_+,.-]*python3/,
			/process == "python3"/,
		];
		for (const id of Object.keys(WF_RUNS))
			for (const s of steps(id))
				for (const line of s.script
					.split("\n")
					.filter((l) => l.includes("python3")))
					expect({
						step: s.name,
						line,
						allowed: allowed.some((a) => a.test(line)),
					}).toEqual({
						step: s.name,
						line,
						allowed: true,
					});
	});

	test("both runs write the same config with the shell integration off and sessions off", () => {
		const tools = (id: string) => steps(id)[0]?.script ?? "";
		for (const id of Object.keys(WF_RUNS)) {
			const t = tools(id);
			const domain = WF_RUNS[id]?.domain;
			for (const line of [
				"shell-integration = none",
				"window-save-state = never",
				"confirm-close-surface = false",
			])
				expect(t).toContain(
					`printf '%s\\n' '${line}' >> "$HOME/Library/Application Support/${domain}/config.yen"`,
				);
			expect(t).toContain(
				`defaults write ${domain} com.yenchat.yen.persistentSessions -bool false`,
			);
			expect(t).toContain(
				`defaults write ${domain} SUEnableAutomaticChecks -bool false`,
			);
			// The job differs between the runs only in the CLI it runs.
			expect(t).toContain(
				webJob(`${WF_RUNS[id]?.app}/Contents/Resources/bin/yen`),
			);
		}
	});

	test("a step before the launch reads nothing the launch or the pane writes", () => {
		// The files the tools step writes for later are not reads.
		const own = (script: string) =>
			script.replace(
				/cat > "[^"]+" <<'YEN_WF_FILE'\n[\s\S]*?\nYEN_WF_FILE\n/g,
				"",
			);
		for (const id of Object.keys(WF_RUNS))
			for (const s of steps(id).slice(0, 2))
				for (const late of [
					"app-pid",
					"pane.txt",
					"cmds.txt",
					"web-done",
					"poll.txt",
				])
					expect({
						step: s.name,
						late,
						found: own(s.script).includes(late),
					}).toEqual({
						step: s.name,
						late,
						found: false,
					});
	});

	test("the watch launches only its own app, polls the table throughout and reads the install requests", () => {
		for (const id of Object.keys(WF_RUNS)) {
			const plan = WF_RUNS[id];
			const watch = steps(id)[2]?.script ?? "";
			expect(watch).toContain(`open -a "${plan?.app}"`);
			expect(watch).toContain(`pgrep -x ${plan?.exe} `);
			expect(watch).toContain("ps -axww -o pid=,ppid=,comm=; sleep 0.1");
			expect(watch).toContain("DEPTH=10 perl");
			expect(watch).toContain("libxcselect");
			expect(watch.indexOf("poller=$!")).toBeLessThan(watch.indexOf("open -a"));
		}
		const end = steps("wf-candidate")[3]?.script ?? "";
		expect(end).toContain('kill -TERM "$pid"');
		expect(end).not.toContain("kill -KILL");
	});

	test("the pane's rc file parses as zsh and runs the job once", () => {
		const zsh = spawnSync("/bin/zsh", ["-n"], {
			input: zshrc(),
			encoding: "utf8",
		});
		expect(zsh.status).toBe(0);
		expect(zshrc()).toContain(
			`mkdir "${WF_DIR}/out/pane-lock" 2> /dev/null || return 0`,
		);
		expect(() => webJob("/a'b")).toThrow("unsafe path");
		expect(() => webJob("/ok", undefined, "/tmp/$(x)")).toThrow("unsafe path");
	});
});

describe("the job and its markers, run here with stand-in CLIs", () => {
	const scratch: string[] = [];
	afterAll(() => {
		for (const d of scratch) rmSync(d, { recursive: true, force: true });
	});

	// The candidate's stand-in answers as the app does; the 1.313 stand-in
	// leaves its answer file and fails as the CLI does when python3 is the stub.
	const FIXED = `#!/bin/sh
shift
case "$*" in
  status) if [ -e "$D/opened" ]; then echo "${WF_ANSWERS.open}"; else echo "${WF_ANSWERS.closed}"; fi; echo "${ACK}" ;;
  "open ${WF_URL}") : > "$D/opened"; echo "${WF_ANSWERS.opened}" ;;
  "back --split") echo "${WF_ANSWERS.rejected}" >&2; exit 2 ;;
  *) exit 9 ;;
esac
`;
	const UNFIXED = `#!/bin/sh
f=$(mktemp "$T/yen-web-command.XXXXXX")
echo '${NOTE}' >&2
exit 1
`;

	const kv = (out: string) =>
		Object.fromEntries(
			out
				.split("\n")
				.filter((l) => l.includes("="))
				.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
		);
	const withoutCommands = (w: Record<string, string>) =>
		Object.fromEntries(
			Object.entries(w).filter(([k]) => !k.startsWith("cmd_")),
		);

	/** Run the job with the stand-in, then the marker reader with t0 = 0. */
	const drive = (cli: string) => {
		const dir = mkdtempSync("/tmp/wfj-");
		const tmp = mkdtempSync("/tmp/wft-");
		scratch.push(dir, tmp);
		mkdirSync(join(dir, "out"));
		const stub = join(dir, "yen");
		writeFileSync(stub, cli);
		chmodSync(stub, 0o755);
		const env = {
			NODE_ENV: "test" as const,
			HOME: dir,
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			D: dir,
			T: tmp,
			YEN_SURFACE_ID: "00000000-0000-0000-0000-000000000000",
		};
		const job = spawnSync(
			"/bin/sh",
			["-c", webJob(stub, { quiet: 0, gap: 0 }, dir, tmp)],
			{ encoding: "utf8", env, timeout: 30_000 },
		);
		const markers = spawnSync(
			"/bin/sh",
			["-c", `O="${dir}/out"\nt0=0\n${COMMAND_MARKERS}`],
			{ encoding: "utf8", env, timeout: 30_000 },
		);
		const pane = readFileSync(join(dir, "out/pane.txt"), "utf8");
		return {
			job,
			m: kv(markers.stdout),
			pane: kv(pane),
			left: readdirSync(tmp),
		};
	};

	test("the fixed CLI's answers hold every answer fact and leave no file", () => {
		const r = drive(FIXED);
		expect(r.job.status).toBe(0);
		expect(r.m).toMatchObject({
			commands: "4",
			"cmd_status-before_exit": "0",
			"cmd_status-before_out1": WF_ANSWERS.closed,
			"cmd_status-before_out2": ACK,
			cmd_open_out1: WF_ANSWERS.opened,
			"cmd_status-after_out1": WF_ANSWERS.open,
			cmd_rejected_exit: "2",
			cmd_rejected_err1: WF_ANSWERS.rejected,
			cmd_rejected_out_lines: "0",
			cmd_rejected_left: "0",
		});
		expect(r.left).toEqual([]);
		expect(r.pane).toEqual({
			pane_ran: "yes",
			pane_python3: "/usr/bin/python3",
			pane_surface: "set",
		});
		const judged = holds(
			record("wf-candidate", {
				...withoutCommands(CANDIDATE_WATCH),
				...r.m,
				poll_first: "0.0",
				poll_last: "9999999999.0",
			}),
		);
		expect(judged).toEqual(allFacts(true));
	});

	test("the unfixed CLI fails every answer fact and leaves a file after each command", () => {
		const r = drive(UNFIXED);
		expect(
			WF_COMMANDS.map((c) => [
				r.m[`cmd_${c.name}_exit`],
				r.m[`cmd_${c.name}_left`],
				r.m[`cmd_${c.name}_err1`],
			]),
		).toEqual([
			["1", "1", NOTE],
			["1", "2", NOTE],
			["1", "3", NOTE],
			["1", "4", NOTE],
		]);
		expect(r.left.length).toBe(4);
		const judged = holds(
			record("wf-control", { ...withoutCommands(CONTROL_WATCH), ...r.m }),
		);
		expect(judged).toEqual(allFacts(false));
	});
});

describe("the process poll", () => {
	test("walks as many ancestors as DEPTH asks, so a pane's python3 reaches the app", () => {
		const dir = mkdtempSync("/tmp/wfp-");
		try {
			const poll = join(dir, "poll.txt");
			// python3 < bash < bash < sh < zsh < login < bash < yen (pid 10)
			writeFileSync(
				poll,
				[
					"@ 100.00",
					"10 1 /Applications/YEN.app/Contents/MacOS/yen",
					"11 10 /bin/bash",
					"12 11 /usr/bin/login",
					"13 12 -zsh",
					"14 13 /bin/sh",
					"15 14 /bin/bash",
					"16 15 /bin/bash",
					"17 16 /usr/bin/python3",
					"",
				].join("\n"),
			);
			writeFileSync(join(dir, "t.pl"), TRIGGERS_PL);
			const run = (depth?: string) =>
				spawnSync("perl", [join(dir, "t.pl"), poll, "99", "10"], {
					encoding: "utf8",
					env: {
						NODE_ENV: "test",
						PATH: "/usr/bin:/bin",
						SHIMS: "python3",
						...(depth ? { DEPTH: depth } : {}),
					},
				}).stdout;
			expect(run()).toContain(
				"trigger_1=1.0|python3|bash<bash<sh<zsh<login<bash|no",
			);
			expect(run("10")).toContain(
				"trigger_1=1.0|python3|bash<bash<sh<zsh<login<bash<yen|yes",
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the committed records", () => {
	test("stand, and the generator's check says so", () => {
		expect(webFixFindingsOf(ROOT)).toEqual([]);
		const r = spawnSync(
			"bun",
			["scripts/rebuild/113-guest-web-fix.ts", "--check"],
			{
				cwd: ROOT,
				encoding: "utf8",
				env: { ...process.env, NODE_ENV: "test" },
				timeout: 60_000,
			},
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`RAN|guest-web-fix|records=${readWebFixRecords(ROOT).length} of 2 findings=0`,
		);
	});
});
