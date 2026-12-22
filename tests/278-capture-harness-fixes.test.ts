import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { factsDigest } from "../scripts/rebuild/lib/capture-digest";
import { appCommit } from "../scripts/rebuild/lib/exit-data";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import {
	frontMsTotal,
	publicFrontApp,
} from "../scripts/rebuild/lib/front-sampler";
import {
	appsOf,
	classifyHolders,
	endHandoffs,
	outermostApp,
	type Proc,
	treeOf,
} from "../scripts/rebuild/lib/handoff-processes";
import { gitShow } from "../scripts/rebuild/lib/host";
import { requireUnchangedSince } from "../scripts/rebuild/lib/pre-quiet";
import { appWindowCountScript } from "../scripts/rebuild/lib/run-guard-script";
import {
	RUNTIME_CAPTURE_EVIDENCE,
	RUNTIME_CAPTURE_JUDGES,
	type RuntimeCapture,
	webContractFindings,
} from "../scripts/rebuild/lib/runtime-capture-judges";
import { sudoCalls } from "../scripts/rebuild/lib/sudo-stub";
import {
	handoffFacts,
	linkPhaseApplies,
	terminalLinkRunProblems,
} from "../scripts/rebuild/lib/terminal-link-facts";
import { timedWait } from "../scripts/rebuild/lib/timed-wait";
import {
	changesWebState,
	copyAcknowledgedRefusal,
	extractShellFunctions,
	isYenExecutable,
	readCliLib,
	shellWebGatePasses,
	staticWebTarget,
	untargetedRefusal,
} from "../scripts/rebuild/lib/web-target";
import {
	listWindows,
	parseWindowList,
	WINDOW_LIST_JXA,
	windowListSummary,
} from "../scripts/rebuild/lib/window-list";

const root = join(import.meta.dir, "..");
const source = readFileSync(
	join(root, "scripts/rebuild/04-capture-runtime.ts"),
	"utf8",
);
const link = source.slice(
	source.indexOf("function runTerminalLinkHarness("),
	source.indexOf("function capturePlan("),
);

function zshrc(): string {
	const fixture = makeFixture();
	try {
		return readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
	} finally {
		rmSync(fixture.home, { recursive: true, force: true });
	}
}

/** The text of one zsh function of the fixture .zshrc. */
function zshFunction(text: string, name: string): string {
	const start = text.indexOf(`${name}() {`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = text.indexOf("\n}\n", start);
	return text.slice(start, end + 3);
}

describe("the runtime capture reads the shell of an app that has no browser", () => {
	const names = [
		"scripts/rebuild/04-capture-runtime.ts",
		"scripts/rebuild/13-runtime-capture-rows.ts",
		"scripts/rebuild/102-guest-runtime-capture.ts",
		"scripts/rebuild/lib/capture-cleanup.ts",
		"scripts/rebuild/lib/capture-safety.ts",
		"scripts/rebuild/lib/fixture-shell.ts",
		"scripts/rebuild/lib/guest-capture.ts",
		"scripts/rebuild/lib/runtime-capture-judges.ts",
	];

	test("no file of the capture names yen web, a link click, a diagnostic launch or the welcome banner", () => {
		const removed =
			/yen[ _]web|\bweb\b|terminal.?link|link phase|hand-?off|diagnos|welcome/gi;
		for (const name of names) {
			const found = readFileSync(join(root, name), "utf8").match(removed);
			expect(`${name}: ${[...new Set(found ?? [])].join(", ")}`).toBe(
				`${name}: `,
			);
		}
	});

	test("the capture runs only in a guest clone: without --guest it refuses and touches nothing", () => {
		const work = mkdtempSync(join(tmpdir(), "t278-guest-"));
		const r = spawnSync(
			"bun",
			[join(root, "scripts/rebuild/04-capture-runtime.ts"), "--work", work],
			{ encoding: "utf8", timeout: 20000 },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("--guest");
		expect(readdirSync(work)).toEqual([]);
	}, 30000);

	test("every judged row reads a guest record", () => {
		expect(Object.keys(RUNTIME_CAPTURE_EVIDENCE).length).toBeGreaterThan(0);
		for (const path of Object.values(RUNTIME_CAPTURE_EVIDENCE))
			expect(path).toStartWith("rebuild/captures/guest/");
	});
});

describe("hand-off processes the link clicks start", () => {
	const table: Proc[] = [
		{ pid: 10, ppid: 1, comm: "/Applications/Copy.app/Contents/MacOS/c" },
		{ pid: 11, ppid: 10, comm: "/usr/bin/login" },
		{ pid: 20, ppid: 1, comm: "/Applications/Old.app/Contents/MacOS/o" },
		{ pid: 30, ppid: 1, comm: "/Applications/Mail H.app/Contents/MacOS/m" },
		{
			pid: 31,
			ppid: 30,
			comm: "/Applications/Mail H.app/Contents/Frameworks/X.framework/Helpers/H.app/Contents/MacOS/h",
		},
		{ pid: 40, ppid: 1, comm: "/usr/bin/other" },
	];
	const holding = new Set([11, 20, 30, 31]);

	test("only a new process outside the copy's tree that holds fixture files is a holder", () => {
		const copy = treeOf(10, table);
		expect([...copy].sort()).toEqual([10, 11]);
		const before = new Set([10, 11, 20]);
		expect(
			classifyHolders({
				table,
				before,
				copyPid: 10,
				copyPaths: ["/Applications/Copy.app/"],
				holds: (pid) => holding.has(pid),
				owned: () => true,
			}),
		).toEqual({ owned: [30, 31], unowned: [] });
	});

	test("a helper's bundle is the outermost app, and the apps that ran before are named by it", () => {
		expect(outermostApp(table[4]?.comm ?? "")).toBe("/Applications/Mail H.app");
		expect(outermostApp("/usr/bin/other")).toBeNull();
		expect([...appsOf(new Set([20, 31]), table)].sort()).toEqual([
			"/Applications/Mail H.app",
			"/Applications/Old.app",
		]);
	});

	function fakeDeps(opts: { stubborn?: number[] }) {
		const alive = new Set([30, 31]);
		const termed: number[] = [];
		let clock = 0;
		return {
			termed,
			deps: {
				alive: (pid: number) => alive.has(pid),
				same: () => true,
				term: (pid: number) => {
					termed.push(pid);
					if (!(opts.stubborn ?? []).includes(pid)) {
						alive.delete(pid);
						// A parent's exit ends its helper too.
						if (pid === 30 && !(opts.stubborn ?? []).includes(31))
							alive.delete(31);
					}
				},
				sleep: (ms: number) => {
					clock += ms;
				},
				now: () => clock,
			},
		};
	}

	test("the parent is ended first, its helper exits with it, and nothing is stuck", () => {
		const { termed, deps } = fakeDeps({});
		const out = endHandoffs([30, 31], table, deps, 5000);
		expect(termed).toEqual([30]);
		expect(out).toEqual({ ended: [31, 30], stuck: [] });
	});

	test("a process that does not exit within the bound is stuck", () => {
		const { deps } = fakeDeps({ stubborn: [30, 31] });
		const out = endHandoffs([30, 31], table, deps, 5000);
		expect(out.stuck).toEqual([30, 31]);
	});

	test("the harness snapshots before the clicks and sweeps after each hand-off click", () => {
		const at = (needle: string) => link.indexOf(needle);
		const order = [
			at("state.handoff = handoffSnapshot()"),
			at("relaunchCopyForLinks(state, session"),
			at("off_point="),
			at('sweepHandoffs(state, "off")'),
			at('showLinkKind(state, "mailto")'),
			at('sweepHandoffs(state, "mailto")'),
		];
		expect(order.every((p) => p >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
	});

	test("a process of an app that ran before the clicks is a holder too, and only proof makes it owned", () => {
		const later: Proc[] = [
			...table,
			{
				pid: 21,
				ppid: 20,
				comm: "/Applications/Old.app/Contents/Frameworks/R.app/Contents/MacOS/r",
			},
		];
		expect(
			classifyHolders({
				table: later,
				before: new Set([10, 11, 20]),
				copyPid: 10,
				copyPaths: ["/Applications/Copy.app/"],
				holds: () => true,
				owned: (pid) => pid === 30,
			}),
		).toEqual({ owned: [30], unowned: [31, 40, 21] });
	});
});

describe("hand-off facts", () => {
	test("a handler that ran before is not observed; one started by the click is", () => {
		const facts = handoffFacts(
			[
				"https_handler_running_before=1 mailto_handler_running_before=0 off_clicked=1 mailto_clicked=1",
				"handoff_count=2 handoff_ended=2 handoff_stuck=0 handoff_foreign_holders=0",
				"handoff_1_after=mailto handoff_1_default_handler=1",
				"handoff_2_after=mailto handoff_2_default_handler=1",
			].join("\n"),
		);
		expect(facts).toEqual({
			yen_terminal_link_handoff_recorded: true,
			yen_terminal_link_https_handoff: "not observed",
			yen_terminal_link_mailto_handoff: "started the default handler",
			yen_terminal_link_handoff_processes: [
				{ after: "mailto", default_handler: true },
				{ after: "mailto", default_handler: true },
			],
			yen_terminal_link_handoff_ended: 2,
			yen_terminal_link_handoff_stuck: 0,
			yen_terminal_link_handoff_foreign_holders: 0,
		});
	});

	test("a click whose handler did not run before and started nothing says so", () => {
		const facts = handoffFacts(
			"https_handler_running_before=0 mailto_handler_running_before=unknown off_clicked=1 mailto_clicked=1\nhandoff_count=0 handoff_ended=0 handoff_stuck=0 handoff_foreign_holders=0\n",
		);
		expect(facts.yen_terminal_link_https_handoff).toBe("started no process");
		expect(facts.yen_terminal_link_mailto_handoff).toBe("not observed");
	});

	test("a hand-off click that never ran reads not clicked", () => {
		// Run 3: no point opened the window, so neither hand-off click ran.
		const facts = handoffFacts(
			"https_handler_running_before=1 mailto_handler_running_before=0 off_clicked=0 mailto_clicked=0\nhandoff_count=0 handoff_ended=0 handoff_stuck=0 handoff_foreign_holders=0\n",
		);
		expect(facts.yen_terminal_link_https_handoff).toBe("not clicked");
		expect(facts.yen_terminal_link_mailto_handoff).toBe("not clicked");
	});

	test("the harness records which hand-off clicks ran", () => {
		expect(source).toContain('state.handoff.clicked.add("off")');
		expect(source).toContain('state.handoff.clicked.add("mailto")');
		expect(source).toContain(
			'off_clicked=${handoff.clicked.has("off") ? 1 : 0}',
		);
	});

	test("the sampler's end is read from its pid, which a sync loop can see", () => {
		const run = source.slice(
			source.indexOf("function launchAndOperate("),
			source.indexOf("function captureRun("),
		);
		expect(run).toContain(
			'waitFor(() => processEnded(sampler.pid), 3000, "sampler-end")',
		);
		expect(source).toContain('return stat === "" || stat.startsWith("Z");');
		expect(run).not.toContain("sampler.exitCode");
	});

	test("no hand-off record reads as not recorded", () => {
		expect(handoffFacts("")).toEqual({
			yen_terminal_link_handoff_recorded: false,
		});
	});

	test("the run fails when the hand-off record is missing, a hand-off is stuck or an unowned process holds fixture files", () => {
		const good: Record<string, unknown> = {
			yen_terminal_link_harness_recorded: true,
			yen_terminal_link_defaults_off: true,
			yen_terminal_link_off_window_closed: true,
			yen_terminal_link_off_split_closed: true,
			yen_terminal_link_capture_window_open: true,
			yen_terminal_link_capture_split_closed: true,
			yen_terminal_link_split_both_open: true,
			yen_terminal_link_mailto_window_closed: true,
			yen_terminal_link_mailto_split_closed: true,
			yen_terminal_link_off_positive_control: true,
			yen_terminal_link_mailto_positive_control: true,
			yen_terminal_link_handoff_recorded: true,
			yen_terminal_link_handoff_stuck: 0,
			yen_terminal_link_handoff_foreign_holders: 0,
		};
		const failing = (shell: Record<string, unknown>) =>
			terminalLinkRunProblems(shell)
				.filter(([ok]) => !ok)
				.map(([, why]) => why);
		expect(failing(good)).toEqual([]);
		expect(
			failing({ ...good, yen_terminal_link_handoff_recorded: false }),
		).toEqual(["the harness did not record the hand-off processes"]);
		expect(failing({ ...good, yen_terminal_link_handoff_stuck: 1 })).toEqual([
			"a hand-off process did not exit after SIGTERM",
		]);
		expect(
			failing({ ...good, yen_terminal_link_handoff_foreign_holders: 1 }),
		).toEqual([
			"a process the run does not own held files under the fixture home",
		]);
		expect(failing({ yen_terminal_link_harness_recorded: false })).toHaveLength(
			1,
		);
	});
});

describe("the mailto click has its own control", () => {
	test("an https click in a new window comes right before the mailto window", () => {
		const control = link.indexOf('showLinkKind(state, "https")');
		const line = link.indexOf("mailto_control_point=");
		const mailto = link.indexOf('showLinkKind(state, "mailto")');
		expect(control).toBeGreaterThanOrEqual(0);
		expect(line).toBeGreaterThan(control);
		expect(mailto).toBeGreaterThan(line);
	});
});

describe("the probe sends no global command and the tree is read before zsh is replaced", () => {
	test("the fixture shell sends no System Events command and never names the copy by identifier", () => {
		// An activation request from a background process is not honored on
		// macOS 27 (guest records: `activate window` done, frontmost false),
		// and the harness may address only the copy's own path.
		const text = zshrc();
		expect(text).not.toContain("System Events");
		expect(text).not.toContain("application id");
		expect(text).not.toContain("osascript");
	});

	test("the harness acknowledges its tree snapshot", () => {
		const wait = source.slice(
			source.indexOf("function waitForProbe("),
			source.indexOf("function waitFor("),
		);
		const snap = wait.indexOf("tree = descendants(rootPid)");
		const ack = wait.indexOf("SNAPSHOT_ACK");
		expect(snap).toBeGreaterThanOrEqual(0);
		expect(ack).toBeGreaterThan(snap);
	});

	function runWait(ack: boolean): { ms: number; status: number | null } {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		if (ack) writeFileSync(join(out, "tree-snapshot"), "");
		const fn = zshFunction(zshrc(), "_p1_wait_snapshot");
		const started = Date.now();
		// The kill bound keeps a wait that lost its own bound from hanging the suite.
		const r = spawnSync(
			"/bin/zsh",
			["-f", "-c", `${fn}\n_p1_wait_snapshot\nprint ok`],
			{
				env: {
					NODE_ENV: "test",
					P1_OUT: out,
					P1_SNAPSHOT_WAIT_TENTHS: "20",
					PATH: "/usr/bin:/bin",
				},
				encoding: "utf8",
				timeout: 10000,
			},
		);
		rmSync(out, { recursive: true, force: true });
		expect(r.stdout.trim()).toBe("ok");
		return { ms: Date.now() - started, status: r.status };
	}

	// The bound is 2 s here; zsh starts in well under that even on a loaded host.
	test("the shell goes on at once when the snapshot was acknowledged", () => {
		expect(runWait(true).ms).toBeLessThan(1500);
	});

	test("the shell goes on after its bound when no acknowledgement comes", () => {
		const { ms, status } = runWait(false);
		expect(status).toBe(0);
		expect(ms).toBeGreaterThanOrEqual(2000);
		expect(ms).toBeLessThan(8000);
	}, 15000);

	test("the probe always replaces zsh with sleep after the bounded wait", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const wait = probe.indexOf("_p1_wait_snapshot");
		// The last done and sleep: the diagnostic branches have their own.
		const done = probe.lastIndexOf(': > "$P1_OUT/done"');
		const exec = probe.lastIndexOf("exec /bin/sleep 600");
		expect(probe.indexOf(': > "$P1_OUT/probe-env"')).toBeLessThan(wait);
		expect(wait).toBeLessThan(done);
		expect(done).toBeLessThan(exec);
		expect(probe.slice(wait, exec)).not.toContain("return");
	});
});

describe("the sudo stub logs one line per invocation", () => {
	test("each call is one line with its arguments kept apart", () => {
		const fixture = makeFixture();
		try {
			const stub = join(fixture.out, "stub-bin/sudo");
			for (const args of [
				["--preserve-env=TERMINFO", "ls"],
				["-e", "f g"],
				[],
				["", "a\nb"],
			]) {
				const r = spawnSync(stub, args, {
					env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
				});
				expect(r.status).toBe(0);
			}
			const log = join(fixture.out, "sudo-stub.log");
			expect(existsSync(log)).toBe(true);
			expect(sudoCalls(readFileSync(log, "utf8"))).toEqual([
				["--preserve-env=TERMINFO", "ls"],
				["-e", "f g"],
				[],
				["", "a\nb"],
			]);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});

	test("the probe runs the three calls through the stub on PATH", () => {
		const text = zshrc();
		expect(text).not.toContain('stub-bin/sudo"');
		expect(text).toContain('PATH="$P1_OUT/stub-bin:$PATH"');
	});
});

describe("the copy is launched to the front and checked there before the probe", () => {
	test("launch and relaunch open the copy without -g", () => {
		const launch = source.slice(
			source.indexOf("function launch("),
			source.indexOf("function frontApp("),
		);
		expect(launch).toContain('"/usr/bin/open",');
		expect(launch).not.toContain('"-g"');
	});

	test("operate fails before the probe window when the copy is not in front", () => {
		const operate = source.slice(
			source.indexOf("function operate("),
			source.indexOf("function descendantNames("),
		);
		const check = operate.indexOf("state.launchedToFront = copyInFront()");
		const refuse = operate.indexOf("if (!state.launchedToFront)");
		const window = operate.indexOf('"new window"');
		expect(check).toBeGreaterThanOrEqual(0);
		expect(refuse).toBeGreaterThan(check);
		expect(window).toBeGreaterThan(refuse);
		expect(operate.slice(refuse, window)).toContain("throw new Error(");
	});

	test("the time in front sums each interval that starts with the copy in front", () => {
		expect(frontMsTotal("")).toBe(0);
		expect(frontMsTotal("1000 0\n1250 1\n1500 1\n1750 0\n2000 1\n")).toBe(500);
		// The last sample has no end, so it adds nothing.
		expect(frontMsTotal("1000 1\n")).toBe(0);
		expect(frontMsTotal("1000 1\nbad line\n1400 0\n")).toBe(400);
	});

	test("a front app other than YEN is recorded as other", () => {
		expect(publicFrontApp("com.yenchat.yenverify")).toBe(
			"com.yenchat.yenverify",
		);
		expect(publicFrontApp("com.yenchat.yen")).toBe("com.yenchat.yen");
		expect(publicFrontApp("com.example.Mail")).toBe("other");
		expect(publicFrontApp("com.yenchat.yen/../x")).toBe("other");
		expect(publicFrontApp("unknown")).toBe("other");
	});

	test("the record carries both front facts and no third-party app name", () => {
		const record = source.slice(
			source.indexOf("function captureRecord("),
			source.indexOf("function operate("),
		);
		expect(record).toContain("copy_launched_to_front: state.launchedToFront");
		expect(record).toContain("copy_front_ms: state.frontMs");
		expect(record).toContain("window_count: state.windowCount");
		expect(record).toContain("config: fixtureConfigLines(");
		expect(record).toContain(
			"front_app_after: publicFrontApp(state.frontAfter)",
		);
		expect(record).toContain(
			"front_app_before: publicFrontApp(state.frontBefore)",
		);
	});
});

describe("hand-off exit bound", () => {
	test("a hand-off gets 30 seconds to exit after SIGTERM", () => {
		const end = source.slice(
			source.indexOf("function endRunHandoffs("),
			source.indexOf("/**\n * Cmd-click the fixture link"),
		);
		expect(end).toContain("HANDOFF_EXIT_MS");
		expect(source).toContain("const HANDOFF_EXIT_MS = 30000;");
	});
});

describe("the OSC 133 A mark is read from PS1 after precmd", () => {
	function ps1Line(): string {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const line = probe.split("\n").find((l) => l.includes("yen_ps1_osc133_a="));
		expect(line).toBeDefined();
		return line as string;
	}

	function runLine(ps1: string): string {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			const r = spawnSync(
				"/bin/zsh",
				["-f", "-c", `PS1=${ps1}\nP1_OUT=${out}\n${ps1Line()}`],
				{ env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" }, encoding: "utf8" },
			);
			expect(r.status).toBe(0);
			return readFileSync(join(out, "shell.txt"), "utf8").trim();
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	}

	test("a PS1 holding the product's A mark reads 1, one without reads 0", () => {
		expect(runLine("$'%{\\e]133;A;cl=line\\a%}%# '")).toBe(
			"yen_ps1_osc133_a=1",
		);
		expect(runLine("'%# '")).toBe("yen_ps1_osc133_a=0");
	});

	test("the line runs after the replay's last precmd call", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const replayEnd = probe.indexOf("_yen_fd=$_p1_osc_fd_saved");
		expect(replayEnd).toBeGreaterThanOrEqual(0);
		expect(probe.indexOf("yen_ps1_osc133_a=")).toBeGreaterThan(replayEnd);
	});

	test("the harness records the PS1 fact and not the replay fact that could never hold", () => {
		expect(source).toContain(
			'yen_osc133_ps1_has_a: shell.yen_ps1_osc133_a === "1"',
		);
		expect(source).not.toContain("yen_osc133_has_a:");
	});
});

describe("the facts digest", () => {
	test("the digest covers every fact but itself and changes with any fact", () => {
		const record = { a: 1, b: { c: [1, 2] } };
		const digest = factsDigest(record);
		expect(factsDigest({ ...record, facts_sha256: "x" })).toBe(digest);
		expect(factsDigest({ b: { c: [1, 2] }, a: 1 })).toBe(digest);
		expect(factsDigest({ ...record, a: 2 })).not.toBe(digest);
	});

	test("the generator writes the digest into the record it commits", () => {
		const commit = source.slice(source.indexOf("function commitCaptureRun("));
		expect(commit).toContain(
			"const text = canonicalJson(withFactsDigest(record));",
		);
	});
});

describe("exactly one probe window, and the probe waits for the harness's go", () => {
	function configText(): string {
		const fixture = makeFixture();
		try {
			return readFileSync(
				join(
					fixture.home,
					"Library/Application Support/com.yenchat.yen/config.yen",
				),
				"utf8",
			);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	}

	test("the fixture config opens no window at launch", () => {
		expect(configText().split("\n")).toContain("initial-window = false");
	});

	test("the window count asks the copy's own path for its terminal windows", () => {
		const target = { bundle: "/tmp/w/YENVerify.app", pid: 42 } as never;
		expect(appWindowCountScript(target)).toBe(
			'tell application "/tmp/w/YENVerify.app" to if it is running then count windows',
		);
	});

	test("operate counts windows after new window and gives the go only for exactly one", () => {
		const operate = source.slice(
			source.indexOf("function operate("),
			source.indexOf("function descendantNames("),
		);
		const window = operate.indexOf('"new window"');
		const count = operate.indexOf("state.windowCount = copyWindowCount(state)");
		const refuse = operate.indexOf("if (state.windowCount !== 1)");
		const go = operate.indexOf("giveProbeGo(state,");
		expect(window).toBeGreaterThanOrEqual(0);
		expect(count).toBeGreaterThan(window);
		expect(refuse).toBeGreaterThan(count);
		expect(go).toBeGreaterThan(refuse);
		expect(operate.slice(refuse, go)).toContain("throw new Error(");
	});

	function runProbeStart(go: string | null): {
		out: string;
		skipped: boolean;
		diag: string;
	} {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			if (go !== null) writeFileSync(join(out, "probe-go"), `${go}\n`);
			const fn = zshFunction(zshrc(), "_p1_wait_go");
			const r = spawnSync(
				"/bin/zsh",
				["-f", "-c", `${fn}\nprint -r -- "go=$(_p1_wait_go)"`],
				{
					env: {
						NODE_ENV: "test",
						P1_OUT: out,
						P1_GO_WAIT_TENTHS: "10",
						PATH: "/usr/bin:/bin",
					},
					encoding: "utf8",
					timeout: 10000,
				},
			);
			return { out: r.stdout.trim(), skipped: false, diag: r.stderr };
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	}

	test("the shell reads the harness's go token", () => {
		expect(runProbeStart("probe").out).toBe("go=probe");
		expect(runProbeStart("diag-p1").out).toBe("go=diag-p1");
	});

	test("with no go within the bound the shell reads nothing", () => {
		expect(runProbeStart(null).out).toBe("go=");
	});

	test("the probe runs nothing without a go, and each diagnostic does only its own step", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const wait = probe.indexOf("_p1_go=$(_p1_wait_go)");
		const skip = probe.indexOf("[[ -z $_p1_go ]]");
		const first = probe.indexOf("zsh_version=");
		expect(wait).toBeGreaterThanOrEqual(0);
		expect(skip).toBeGreaterThan(wait);
		expect(first).toBeGreaterThan(skip);
		const skipLine = probe.slice(skip, probe.indexOf("\n", skip));
		expect(skipLine).toContain("exec /bin/sleep 600");
		for (const diag of ["diag-p1", "diag-p2", "diag-p3"])
			expect(probe.slice(skip, first)).toContain(`[[ $_p1_go == ${diag} ]]`);
	});

	test("the bash probe also waits for the go", () => {
		const fixture = makeFixture({ entryShell: "bash" });
		try {
			const rc = readFileSync(join(fixture.home, ".bashrc"), "utf8");
			expect(rc).toContain("_p1_bash_wait_go");
			const gate = rc.indexOf("_p1_bash_wait_go ||");
			expect(gate).toBeGreaterThanOrEqual(0);
			expect(gate).toBeLessThan(rc.indexOf('echo "bash_version='));
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	});
});

describe("declared diagnostic launches", () => {
	test("a diagnostic writes no capture record and makes no hand-off click", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const diag = capture.indexOf("if (diagnostic)");
		const commit = capture.indexOf("commitCaptureRun(");
		expect(diag).toBeGreaterThanOrEqual(0);
		expect(commit).toBeGreaterThan(diag);
		expect(capture.slice(diag, commit)).toContain("return;");
		const p2 = source.slice(
			source.indexOf("function diagnoseClicks("),
			source.indexOf("function diagnoseClicks(") + 2500,
		);
		expect(p2).not.toContain("sweepHandoffs");
		expect(p2).not.toContain('"mailto"');
		expect(p2).not.toContain("setLinkPrefsLive(null");
	});
});

describe("the copy's window list from outside", () => {
	test("the listing reads only owner pid, layer, bounds and the on-screen flag", () => {
		expect(WINDOW_LIST_JXA).toContain("CGWindowListCopyWindowInfo");
		for (const key of [
			"kCGWindowOwnerPID",
			"kCGWindowLayer",
			"kCGWindowBounds",
			"kCGWindowIsOnscreen",
		])
			expect(WINDOW_LIST_JXA).toContain(key);
		for (const banned of [
			"kCGWindowName",
			"kCGWindowOwnerName",
			"System Events",
			"Application(",
			"CGEvent",
			"CGWindowListCreateImage",
		])
			expect(WINDOW_LIST_JXA).not.toContain(banned);
	});

	test("a listing line becomes a window, and other lines are refused", () => {
		expect(
			parseWindowList("0 189 301 1733 824 1\n103 1818 103 237 21 0\n"),
		).toEqual([
			{ layer: 0, x: 189, y: 301, width: 1733, height: 824, onScreen: true },
			{ layer: 103, x: 1818, y: 103, width: 237, height: 21, onScreen: false },
		]);
		expect(() => parseWindowList("0 1 2 3\n")).toThrow();
	});

	test("the summary counts layer 0 windows and the on-screen ones", () => {
		const list = parseWindowList(
			"0 0 0 800 600 1\n0 10 10 400 300 0\n3 0 0 50 50 1\n",
		);
		expect(windowListSummary(list)).toBe(
			"windows=3 layer0=2 layer0_on_screen=1 list=0:0,0,800x600:on;0:10,10,400x300:off;3:0,0,50x50:on",
		);
		expect(windowListSummary([])).toBe(
			"windows=0 layer0=0 layer0_on_screen=0 list=none",
		);
	});

	test("listing a process with no windows reads an empty list", () => {
		expect(listWindows(process.pid)).toEqual([]);
	});

	test("D1 lists windows before each split command, with activate and focus before the second", () => {
		expect(source).toContain(
			'const DIAGNOSTICS = ["P1", "P2", "P3", "D1", "D3"] as const;',
		);
		const d1 = source.slice(
			source.indexOf("function diagnoseKeyWindow("),
			source.indexOf("function diagnoseKeyWindow(") + 2500,
		);
		const list1 = d1.indexOf('windowLine(state, "before_split_1")');
		const go1 = d1.indexOf('giveProbeGo(state, "diag-d1")');
		const activate = d1.indexOf("activateTerminal(");
		const focus = d1.indexOf("appTerminalFocusScript(");
		const list2 = d1.indexOf('windowLine(state, "before_split_2")');
		const go2 = d1.indexOf('"probe-go2"');
		expect(list1).toBeGreaterThanOrEqual(0);
		expect(go1).toBeGreaterThan(list1);
		expect(activate).toBeGreaterThan(go1);
		expect(focus).toBeGreaterThan(activate);
		expect(list2).toBeGreaterThan(focus);
		expect(go2).toBeGreaterThan(list2);
		expect(d1).not.toContain("sweepHandoffs");
	});

	test("P1 lists windows before its go", () => {
		const diag = source.slice(
			source.indexOf("function runDiagnostic("),
			source.indexOf("function diagnoseClicks("),
		);
		const list = diag.indexOf('windowLine(state, "before_split")');
		const go = diag.indexOf(
			"giveProbeGo(state, `diag-${which.toLowerCase()}`)",
		);
		expect(list).toBeGreaterThanOrEqual(0);
		expect(go).toBeGreaterThan(list);
	});

	test("the D1 shell runs two split steps and waits for the second go", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const start = probe.indexOf("[[ $_p1_go == diag-d1 ]]");
		expect(start).toBeGreaterThanOrEqual(0);
		const branch = probe.slice(start, probe.indexOf("fi\n", start));
		const first = branch.indexOf("diag-open-split-1.txt");
		const step = branch.indexOf('"$P1_OUT/step1-done"');
		const wait = branch.indexOf("_p1_wait_go probe-go2");
		const second = branch.indexOf("diag-open-split-2.txt");
		expect(first).toBeGreaterThanOrEqual(0);
		expect(step).toBeGreaterThan(first);
		expect(wait).toBeGreaterThan(step);
		expect(second).toBeGreaterThan(wait);
	});
});

describe("a kept reference DMG", () => {
	test("is used only when its sha256 equals the recorded one", () => {
		const stage = source.slice(
			source.indexOf("function stageReleaseApp("),
			source.indexOf("function makeVerifyCopy("),
		);
		const given = stage.indexOf('argValue("--dmg")');
		const compare = stage.indexOf("!== reference.release.sha256");
		expect(given).toBeGreaterThanOrEqual(0);
		expect(compare).toBeGreaterThan(given);
		expect(stage.slice(compare, compare + 300)).toContain("throw new Error(");
	});
});

describe("the operator snapshot is covered up to the launch", () => {
	test("a change between the before snapshot and the quiet window refuses before anything launches", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const before = capture.indexOf("const before = snapshotOperatorState();");
		const check = capture.indexOf("requireUnchangedSince(before);");
		const guard = capture.indexOf("session = beforeRun(");
		expect(before).toBeGreaterThanOrEqual(0);
		expect(check).toBeGreaterThan(before);
		expect(guard).toBeGreaterThan(check);
		expect(capture.slice(check, guard)).not.toContain("launch");
		expect(source).toContain(
			'import { requireUnchangedSince } from "./lib/pre-quiet";',
		);
	});

	test("the pre-quiet check refuses with each changed path, and passes when nothing changed", () => {
		const before = new Map([
			["Library/Preferences/com.yenchat.yen.plist", "file:1:a"],
			[".zshrc", "file:2:b"],
		]);
		expect(() =>
			requireUnchangedSince(before, () => new Map(before)),
		).not.toThrow();
		const after = new Map(before);
		after.set("Library/Preferences/com.yenchat.yen.plist", "file:1:c");
		expect(() => requireUnchangedSince(before, () => after)).toThrow(
			"QUIET-REFUSAL: operator roots changed while the copy was prepared, before the quiet window: Library/Preferences/com.yenchat.yen.plist; nothing launched",
		);
	});

	test("a diagnostic names each changed operator path", () => {
		const report = source.slice(
			source.indexOf("function reportDiagnostic("),
			source.indexOf("function captureRun("),
		);
		expect(report).toContain('changed.join(", ")');
	});
});

describe("every yen web command names the verify copy as its target", () => {
	const PREFIX =
		'YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH=1 YEN_WEB_TARGET_EXECUTABLE_PATH="$_p1_web_target" "$YEN_BIN_DIR/yen" web ';

	test("each web call in the fixture shell goes through the gated, targeted wrapper", () => {
		const text = zshrc();
		const direct = text.split('"$YEN_BIN_DIR/yen" web ').length - 1;
		const targeted = text.split(PREFIX).length - 1;
		expect(direct).toBe(targeted);
		expect(direct).toBeGreaterThanOrEqual(2);
		expect(text.split("_p1_web ").length - 1).toBeGreaterThan(20);
		const probe = zshFunction(text, "_p1_probe");
		expect(probe).not.toContain('"$YEN_BIN_DIR/yen" web ');
	});

	test("the target comes from the harness's web-target file, and a missing file reads as no target", () => {
		const out = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			const fn = zshFunction(zshrc(), "_p1_web_env");
			const runIt = () =>
				spawnSync(
					"/bin/zsh",
					[
						"-f",
						"-c",
						`${fn}\nif _p1_web_env; then print -r -- "t=$_p1_web_target"; else print -r -- none; fi`,
					],
					{
						env: { NODE_ENV: "test", P1_OUT: out, PATH: "/usr/bin:/bin" },
						encoding: "utf8",
						timeout: 10000,
					},
				).stdout.trim();
			expect(runIt()).toBe("none");
			writeFileSync(
				join(out, "web-target"),
				"/Users/dev/w/YENVerify.app/Contents/MacOS/yenverify\n",
			);
			expect(runIt()).toBe(
				"t=/Users/dev/w/YENVerify.app/Contents/MacOS/yenverify",
			);
		} finally {
			rmSync(out, { recursive: true, force: true });
		}
	});

	test("the probe runs no web command without a target", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const gate = probe.indexOf("_p1_web_env || {");
		const firstWeb = probe.indexOf("_p1_web ");
		const goSkip = probe.indexOf("[[ -z $_p1_go ]]");
		expect(gate).toBeGreaterThan(goSkip);
		expect(firstWeb).toBeGreaterThan(gate);
		const line = probe.slice(gate, probe.indexOf("\n", gate));
		expect(line).toContain("exec /bin/sleep 600");
	});

	test("the CLI reads the two target variables", () => {
		const cli = readFileSync(
			join(import.meta.dir, "../yen-cli/commands/core/web"),
			"utf8",
		);
		expect(cli).toContain('"${YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH:-}" == "1"');
		expect(cli).toContain(
			'explicit=$(trim_whitespace "${YEN_WEB_TARGET_EXECUTABLE_PATH:-}")',
		);
	});

	test("the harness writes the target before the launch and targets its own CLI calls", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const write = capture.indexOf("writeWebTarget(fixture, app);");
		const launch = capture.indexOf("launchAndOperate(");
		expect(write).toBeGreaterThanOrEqual(0);
		expect(launch).toBeGreaterThan(write);
		const cli = source.slice(
			source.indexOf("function yenCli("),
			source.indexOf("function webStatusTokens("),
		);
		expect(cli).toContain('YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH: "1"');
		expect(cli).toContain(
			"YEN_WEB_TARGET_EXECUTABLE_PATH: copyExecutable(app)",
		);
	});

	test("the harness trusts a browser status only from the copy itself", () => {
		const close = source.slice(
			source.indexOf("function closeBrowserSurfaces("),
			source.indexOf("function activateTerminal("),
		);
		const wait = close.slice(
			close.indexOf("waitFor("),
			close.indexOf("}, 8000)"),
		);
		expect(wait).toContain("status.acknowledged === copyExecutable(app) &&");
		const tokens = source.slice(
			source.indexOf("function webStatusTokens("),
			source.indexOf("function closeBrowserSurfaces("),
		);
		expect(tokens).toContain(
			"acknowledged: ackPath(parsed.acknowledged_executable)",
		);
	});
});

describe("a failed diagnostic keeps what it saw", () => {
	test("the DIAG lines print before the failure is thrown", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const fail = capture.indexOf("	if (failure) {");
		const print = capture.indexOf("printDiagLines(state);", fail);
		const thrown = capture.indexOf("FAIL|runtime-capture|", fail);
		expect(fail).toBeGreaterThanOrEqual(0);
		expect(print).toBeGreaterThan(fail);
		expect(thrown).toBeGreaterThan(print);
	});
});

describe("a web command that changes state goes only to a copy that named itself", () => {
	function runWeb(
		statusOut: string,
		verb: string,
	): { out: string; calls: string; gate: string } {
		const dir = mkdtempSync(join(tmpdir(), "t278-"));
		try {
			const bin = join(dir, "bin");
			mkdirSync(bin);
			writeFileSync(
				join(bin, "yen"),
				`#!/bin/sh\necho "$YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH|$YEN_WEB_TARGET_EXECUTABLE_PATH|$*" >> "${dir}/calls"\nif [ "$2" = status ]; then printf '%s\\n' "${statusOut}"; fi\nexit 0\n`,
			);
			chmodSync(join(bin, "yen"), 0o755);
			const out = join(dir, "out");
			mkdirSync(out);
			const fns = ["_p1_web_env", "_p1_web"]
				.map((n) => zshFunction(zshrc(), n))
				.join("\n");
			writeFileSync(
				join(out, "web-target"),
				"/Users/dev/c/YENVerify.app/Contents/MacOS/yenverify\n",
			);
			const r = spawnSync(
				"/bin/zsh",
				[
					"-f",
					"-c",
					`${fns}\n_p1_web_env\n_p1_web ${verb}; print -r -- "rc=$?"\n_p1_web ${verb}; print -r -- "rc=$?"`,
				],
				{
					env: {
						NODE_ENV: "test",
						P1_OUT: out,
						YEN_BIN_DIR: bin,
						PATH: "/usr/bin:/bin",
					},
					encoding: "utf8",
					timeout: 10000,
				},
			);
			const gatePath = join(out, "web-gate.txt");
			return {
				out: r.stdout.trim(),
				calls: existsSync(join(dir, "calls"))
					? readFileSync(join(dir, "calls"), "utf8").trim()
					: "",
				gate: existsSync(gatePath) ? readFileSync(gatePath, "utf8").trim() : "",
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	const T = "/Users/dev/c/YENVerify.app/Contents/MacOS/yenverify";

	test("a status naming the copy lets the command through, targeted, after a fresh status each time", () => {
		const r = runWeb(
			`window=closed split=closed\nacknowledged_executable=${T}`,
			"open --split",
		);
		expect(r.out).toBe("rc=0\nrc=0");
		expect(r.calls.split("\n")).toEqual([
			`1|${T}|web status`,
			`1|${T}|web open --split`,
			`1|${T}|web status`,
			`1|${T}|web open --split`,
		]);
		expect(r.gate).toBe("gate=ok open\ngate=ok open");
	});

	test("a status naming another executable or none sends nothing more", () => {
		for (const status of [
			"window=closed split=closed\nacknowledged_executable=/Applications/YEN.app/Contents/MacOS/yen",
			"window=closed split=closed",
		]) {
			const r = runWeb(status, "close --automatic");
			expect(r.out).toBe("rc=97\nrc=97");
			expect(r.calls.split("\n")).toEqual([`1|${T}|web status`]);
			expect(r.gate.startsWith("gate=failed close")).toBe(true);
		}
	});

	test("a status command itself is sent targeted and ungated", () => {
		const r = runWeb("window=closed split=closed", "status");
		expect(r.out).toBe(
			"window=closed split=closed\nrc=0\nwindow=closed split=closed\nrc=0",
		);
		expect(r.calls.split("\n")).toEqual([
			`1|${T}|web status`,
			`1|${T}|web status`,
		]);
	});

	test("the shell's gate record fails the run on a failed gate and counts its passes", () => {
		expect(shellWebGatePasses("")).toBe(0);
		expect(shellWebGatePasses("gate=ok verb=open\ngate=ok verb=close\n")).toBe(
			2,
		);
		expect(() =>
			shellWebGatePasses("gate=ok verb=open\ngate=failed verb=reload\n"),
		).toThrow("WEB-GATE");
	});

	test("the harness's own state-changing CLI call first needs a status that names the copy", () => {
		for (const verb of ["open", "close", "reload", "back", "forward"])
			expect(changesWebState(["web", verb, "--split"])).toBe(true);
		for (const args of [["web", "status"], ["pane", "cwd"], ["web"], []])
			expect(changesWebState(args)).toBe(false);
		const exe = "/w/YENVerify.app/Contents/MacOS/yenverify";
		expect(copyAcknowledgedRefusal(exe, exe)).toBeNull();
		expect(copyAcknowledgedRefusal("", exe)).toContain("no executable");
		expect(
			copyAcknowledgedRefusal("/Applications/YEN.app/Contents/MacOS/yen", exe),
		).toContain("another executable");
		expect(copyAcknowledgedRefusal("", "")).toContain("WEB-GATE");
	});
});

describe("a copy whose CLI would post without a target is refused before launch", () => {
	const CLI = readFileSync(
		join(import.meta.dir, "../yen-cli/commands/core/web"),
		"utf8",
	);
	const LIB = readCliLib(join(import.meta.dir, "../yen-cli"));

	function fakeCopy(): { dir: string; resources: string; exe: string } {
		const dir = mkdtempSync(join(tmpdir(), "t278-"));
		const app = join(dir, "YENVerify.app");
		mkdirSync(join(app, "Contents/Resources"), { recursive: true });
		mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
		const exe = join(app, "Contents/MacOS/yenverify");
		writeFileSync(exe, "#!/bin/sh\n");
		chmodSync(exe, 0o755);
		writeFileSync(
			join(app, "Contents/Info.plist"),
			'<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yenverify</string></dict></plist>\n',
		);
		return { dir, resources: join(app, "Contents/Resources"), exe };
	}

	test("the resolver functions come out of the CLI whole", () => {
		const fns = extractShellFunctions(CLI, [
			"trim_whitespace",
			"resolve_target_executable_path",
		]);
		expect(fns.startsWith("trim_whitespace() {")).toBe(true);
		expect(fns).toContain("resolve_target_executable_path() {");
		expect(fns).not.toContain("post_web_command");
		expect(() => extractShellFunctions(CLI, ["no_such_function"])).toThrow();
	});

	test("the candidate's CLI names the verify copy", () => {
		const c = fakeCopy();
		try {
			expect(staticWebTarget(CLI, c.resources, LIB)).toBe(realpathSync(c.exe));
		} finally {
			rmSync(c.dir, { recursive: true, force: true });
		}
	});

	test("the reference CLI, which knows no verify copy, names nothing", () => {
		const commit = appCommit(join(import.meta.dir, ".."));
		const reference = gitShow(commit, "yen-cli/commands/core/web");
		const referenceLib = gitShow(commit, "yen-cli/lib/common.sh");
		expect(reference).toContain("*/YEN.app/Contents/Resources)");
		const c = fakeCopy();
		try {
			expect(staticWebTarget(reference, c.resources, referenceLib)).toBe("");
		} finally {
			rmSync(c.dir, { recursive: true, force: true });
		}
	});

	test("the refusal holds whenever another YEN runs and the target is not the copy", () => {
		const exe = "/Users/dev/c/YENVerify.app/Contents/MacOS/yenverify";
		expect(untargetedRefusal(exe, exe, 1)).toBeNull();
		expect(untargetedRefusal("", exe, 0)).toBeNull();
		expect(untargetedRefusal("", exe, 1)).toContain("UNTARGETED-REFUSAL");
		expect(
			untargetedRefusal("/Applications/YEN.app/Contents/MacOS/yen", exe, 2),
		).toContain("UNTARGETED-REFUSAL");
	});

	test("a YEN process is told by its executable path", () => {
		expect(isYenExecutable("/Applications/YEN.app/Contents/MacOS/yen")).toBe(
			true,
		);
		expect(
			isYenExecutable("/Users/dev/w/YENVerify.app/Contents/MacOS/yenverify"),
		).toBe(true);
		expect(
			isYenExecutable("/Users/dev/zig-out/YEN.app/Contents/MacOS/YEN"),
		).toBe(true);
		expect(isYenExecutable("/bin/zsh")).toBe(false);
		expect(
			isYenExecutable("/Applications/Other.app/Contents/MacOS/yen-helper"),
		).toBe(false);
	});

	test("the capture checks before the quiet window and launches nothing on refusal", () => {
		const capture = source.slice(
			source.indexOf("function captureRun("),
			source.indexOf("function main()"),
		);
		const copy = capture.indexOf("makeVerifyCopy(");
		const check = capture.indexOf("refuseUntargetedCopy(app);");
		const guard = capture.indexOf("session = beforeRun(");
		expect(check).toBeGreaterThan(copy);
		expect(guard).toBeGreaterThan(check);
	});
});

describe("D1 and P2 print what they saw before closing the browser", () => {
	test("the lines are flushed before closeBrowserSurfaces", () => {
		for (const name of [
			"function diagnoseKeyWindow(",
			"function diagnoseClicks(",
		]) {
			const fn = source.slice(
				source.indexOf(name),
				source.indexOf(name) + 3000,
			);
			const flush = fn.indexOf("flushDiagLines(state);");
			const close = fn.indexOf("closeBrowserSurfaces(");
			expect(flush).toBeGreaterThanOrEqual(0);
			expect(close).toBeGreaterThan(flush);
		}
	});
});

describe("the probe's web commands run after the dictionary focused the terminal", () => {
	test("activate and focus terminal 1 come before the probe's go", () => {
		const operate = source.slice(
			source.indexOf("function operate("),
			source.indexOf("function descendantNames("),
		);
		const count = operate.indexOf("if (state.windowCount !== 1)");
		const focus = operate.indexOf("focusProbeTerminal(state);");
		const go = operate.indexOf('giveProbeGo(state, "probe")');
		expect(focus).toBeGreaterThan(count);
		expect(go).toBeGreaterThan(focus);
		const fn = source.slice(
			source.indexOf("function focusProbeTerminal("),
			source.indexOf("function focusProbeTerminal(") + 600,
		);
		expect(fn.indexOf("activateTerminal(")).toBeLessThan(
			fn.indexOf("appTerminalFocusScript("),
		);
	});

	test("the record's method says so", () => {
		expect(source).toContain(
			"web commands judged after the dictionary's activate and focus terminal 1",
		);
	});
});

describe("the hand-off clicks run only where a row judges them", () => {
	test("only the sessions-off zsh candidate capture runs the link phase", () => {
		expect(
			linkPhaseApplies({
				entryShell: "zsh",
				persistentSessions: false,
				candidate: true,
			}),
		).toBe(true);
		expect(
			linkPhaseApplies({
				entryShell: "zsh",
				persistentSessions: true,
				candidate: true,
			}),
		).toBe(false);
		expect(
			linkPhaseApplies({
				entryShell: "zsh",
				persistentSessions: false,
				candidate: false,
			}),
		).toBe(false);
		expect(
			linkPhaseApplies({
				entryShell: "bash",
				persistentSessions: false,
				candidate: true,
			}),
		).toBe(false);
	});

	test("the harness gates the link phase and its record checks on that predicate", () => {
		const operate = source.slice(
			source.indexOf("function operate("),
			source.indexOf("function descendantNames("),
		);
		expect(operate).toContain("if (linkPhaseApplies(linkPhaseInputs(state)))");
		expect(operate).not.toContain('if (state.entryShell === "zsh") {');
		const cli = source.slice(
			source.indexOf("function fixtureCliProbeProblems("),
			source.indexOf("function runProblemsBash("),
		);
		expect(cli).toContain(
			"...(linkPhase ? terminalLinkRunProblems(shell) : [])",
		);
	});
});

describe("the probe runs the split sequence before the window sequence", () => {
	test("split first, then the window, with no close before the split", () => {
		const seq = zshFunction(zshrc(), "_p1_web_sequence");
		const order = [
			"_p1_web reload --target split",
			"_p1_web back --target split",
			"_p1_web open --split",
			"web-status-after-split.txt",
			"web-reload-split-open.txt",
			"web-close-split.txt",
			"web-back-automatic.txt",
			'_p1_web open > "$o/web-open.txt"',
			'"$o/web-status.txt"',
			"web-close-automatic.txt",
			"web-back-window-closed.txt",
		].map((needle) => seq.indexOf(needle));
		for (let i = 0; i < order.length; i += 1) {
			expect(order[i]).toBeGreaterThanOrEqual(0);
			if (i > 0) expect(order[i]).toBeGreaterThan(order[i - 1] as number);
		}
		expect(zshrc()).not.toContain("web-close-before-split");
		expect(zshFunction(zshrc(), "_p1_probe")).toContain(
			'_p1_web_sequence "$P1_OUT"',
		);
	});
});

describe("the web judges assert only the documented contract", () => {
	const COPY = "<verify-copy>/Contents/MacOS/yenverify";
	const ok = (): RuntimeCapture["shell"] =>
		({
			yen_web_reload_split_closed_exit: 2,
			yen_web_back_split_closed_exit: 2,
			yen_web_open_split_exit: 0,
			yen_web_status_after_split_exit: 0,
			yen_web_status_after_split: {
				window: "closed",
				split: "open",
				acknowledged_executable: COPY,
			},
			yen_web_reload_split_open_exit: 0,
			yen_web_back_split_open_exit: 2,
			yen_web_forward_split_open_exit: 2,
			yen_web_close_split_exit: 0,
			yen_web_back_automatic_exit: 2,
			yen_web_open_exit: 0,
			yen_web_status_exit: 0,
			yen_web_status: {
				window: "open",
				split: "closed",
				acknowledged_executable: COPY,
			},
			yen_web_close_automatic_exit: 0,
			yen_web_back_window_closed_exit: 2,
		}) as RuntimeCapture["shell"];
	const all = (f: ReturnType<typeof webContractFindings>) => [
		...f.open,
		...f.status,
		...f.split,
		...f.stateful,
	];

	test("the contract's answers in the new order give no finding", () => {
		expect(all(webContractFindings(ok(), COPY))).toEqual([]);
	});

	test("undocumented exit values of a navigation, history answers and message texts are judged by no row", () => {
		const shell = ok() as Record<string, unknown>;
		shell.yen_web_back_split_open_exit = 1;
		shell.yen_web_forward_split_open_exit = 0;
		shell.yen_web_back_split_open_no_history = false;
		shell.yen_web_close_split_ok = false;
		shell.yen_web_back_automatic_no_history = false;
		expect(
			all(webContractFindings(shell as RuntimeCapture["shell"], COPY)),
		).toEqual([]);
	});

	test("a refusal counts only with the documented exit 2", () => {
		for (const exit of [1, 97, 126, 127]) {
			const shell = ok() as Record<string, unknown>;
			shell.yen_web_reload_split_closed_exit = exit;
			expect(
				all(webContractFindings(shell as RuntimeCapture["shell"], COPY)),
			).toEqual([
				`reload --target split with no split exited ${exit}, not the refusal exit 2`,
			]);
		}
	});

	test("each documented expectation fails when broken", () => {
		const cases: [
			string,
			unknown,
			keyof ReturnType<typeof webContractFindings>,
		][] = [
			["yen_web_open_exit", 2, "open"],
			["yen_web_status_exit", 2, "status"],
			["yen_web_open_split_exit", 2, "split"],
			["yen_web_status_after_split_exit", 1, "split"],
			["yen_web_reload_split_closed_exit", 0, "stateful"],
			["yen_web_back_split_closed_exit", 0, "stateful"],
			["yen_web_reload_split_open_exit", 2, "stateful"],
			["yen_web_close_split_exit", 2, "stateful"],
			["yen_web_back_automatic_exit", 0, "stateful"],
			["yen_web_close_automatic_exit", 2, "stateful"],
			["yen_web_back_window_closed_exit", 0, "stateful"],
			["yen_web_back_window_closed_exit", null, "stateful"],
		];
		for (const [key, value, part] of cases) {
			const shell = { ...ok(), [key]: value } as RuntimeCapture["shell"];
			expect(webContractFindings(shell, COPY)[part].length).toBeGreaterThan(0);
		}
		const statuses: [
			string,
			Record<string, unknown>,
			keyof ReturnType<typeof webContractFindings>,
		][] = [
			[
				"yen_web_status",
				{ window: "closed", split: "closed", acknowledged_executable: COPY },
				"status",
			],
			[
				"yen_web_status",
				{ window: "open", split: "open", acknowledged_executable: COPY },
				"status",
			],
			[
				"yen_web_status",
				{
					window: "open",
					split: "closed",
					focused: "other",
					acknowledged_executable: COPY,
				},
				"status",
			],
			[
				"yen_web_status",
				{
					window: "open",
					split: "closed",
					acknowledged_executable: "<verify-copy>/Contents/MacOS/yen",
				},
				"status",
			],
			[
				"yen_web_status_after_split",
				{ window: "closed", split: "closed", acknowledged_executable: COPY },
				"split",
			],
			[
				"yen_web_status_after_split",
				{ window: "open", split: "open", acknowledged_executable: COPY },
				"split",
			],
			[
				"yen_web_status_after_split",
				{ window: "closed", split: "open" },
				"split",
			],
		];
		for (const [key, value, part] of statuses) {
			const shell = { ...ok(), [key]: value } as RuntimeCapture["shell"];
			expect(webContractFindings(shell, COPY)[part].length).toBeGreaterThan(0);
		}
		expect(webContractFindings(ok(), undefined).status.length).toBeGreaterThan(
			0,
		);
	});

	test("the four web rows read the copy's executable from the record, not a typed name", () => {
		const record = {
			capture: { evidence: "executed" },
			copy: { bundle_identifier: "com.yenchat.yenverify" },
			cleanup: {
				descendants_left: 0,
				yenverify_left: 0,
				preferences_restored: true,
			},
			fixture: { persistent_sessions: "off" },
			launch: { probe_completed: true, copy_executable: COPY },
			operator_state: { changed_paths: 0 },
			process: {},
			shell: ok(),
		} as unknown as RuntimeCapture;
		const judged = [
			"ECA-web-open",
			"ECA-web-status",
			"ECA-web-open-split",
			"ECA-web-stateful-targets",
		].map((id) =>
			(RUNTIME_CAPTURE_JUDGES[id] as (r: RuntimeCapture) => string[])(
				record,
			).filter(
				(f) =>
					f.includes("web") ||
					f.includes("acknowledged") ||
					f.includes("split") ||
					f.includes("window"),
			),
		);
		expect(judged).toEqual([[], [], [], []]);
		const other = {
			...record,
			launch: {
				...record.launch,
				copy_executable: "<verify-copy>/Contents/MacOS/other",
			},
		} as RuntimeCapture;
		expect(
			(
				RUNTIME_CAPTURE_JUDGES["ECA-web-status"] as (
					r: RuntimeCapture,
				) => string[]
			)(other).some((f) => f.includes("acknowledged")),
		).toBe(true);
	});

	test("the harness's commit checks use the same contract and record the copy's executable", () => {
		const split = source.slice(
			source.indexOf("function fixtureWebSplitProbeProblems("),
			source.indexOf("function fixtureCliProbeProblems("),
		);
		expect(split).toContain("webContractFindings(");
		expect(split).not.toContain('afterSplit?.window === "open"');
		expect(source).toContain(
			"copy_executable: clean(copyExecutable(state.app))",
		);
	});
});

describe("D3: the old order, the second focus, and the new order", () => {
	test("the harness drives four steps with the focus before part 1, again before its second split, and before part 2", () => {
		expect(source).toContain(
			'const DIAGNOSTICS = ["P1", "P2", "P3", "D1", "D3"] as const;',
		);
		const fn = source.slice(
			source.indexOf("function diagnoseOrders("),
			source.indexOf("function diagnoseOrders(") + 4000,
		);
		const marks = [
			"focusProbeTerminal(state);",
			'giveProbeGo(state, "diag-d3")',
			'"step1-done"',
			'windowLine(state, "after_window_closed")',
			'"probe-go2"',
			'"step2-done"',
			"focusProbeTerminal(state);",
			'windowLine(state, "after_second_focus")',
			'"probe-go3"',
			'"step3-done"',
			"closeBrowserSurfaces(state.app);",
			"focusProbeTerminal(state);",
			'"probe-go4"',
			"webContractFindings(",
			"flushDiagLines(state);",
		];
		let at = -1;
		for (const mark of marks) {
			const next = fn.indexOf(mark, at + 1);
			expect(next).toBeGreaterThan(at);
			at = next;
		}
		expect(fn).not.toContain("sweepHandoffs");
	});

	test("the D3 shell runs the old order, two splits, then the probe's own sequence", () => {
		const probe = zshFunction(zshrc(), "_p1_probe");
		const start = probe.indexOf("[[ $_p1_go == diag-d3 ]]");
		expect(start).toBeGreaterThanOrEqual(0);
		const branch = probe.slice(start, probe.indexOf("\n  fi\n", start));
		const marks = [
			"_p1_web open >",
			"_p1_web status >",
			"_p1_web close --automatic >",
			'"$P1_OUT/step1-done"',
			"_p1_wait_go probe-go2",
			"_p1_web open --split >",
			'"$P1_OUT/step2-done"',
			"_p1_wait_go probe-go3",
			"_p1_web open --split >",
			'"$P1_OUT/step3-done"',
			"_p1_wait_go probe-go4",
			'_p1_web_sequence "$P1_OUT/d3"',
			'"$P1_OUT/done"',
		];
		let at = -1;
		for (const mark of marks) {
			const next = branch.indexOf(mark, at + 1);
			expect(next).toBeGreaterThan(at);
			at = next;
		}
	});
});

describe("each timed wait is logged with its limit", () => {
	test("a met wait reports its elapsed time and limit", () => {
		let t = 1000;
		let calls = 0;
		const r = timedWait(
			"front",
			() => ++calls >= 3,
			5000,
			() => {
				t += 250;
			},
			() => t,
		);
		expect(r.met).toBe(true);
		expect(r.line).toBe(
			"RAN|runtime-wait|label=front limit_ms=5000 elapsed_ms=500 met=true",
		);
	});

	test("a wait that passes its limit reports met=false after one last check", () => {
		let t = 0;
		let calls = 0;
		const r = timedWait(
			"probe",
			() => {
				calls += 1;
				return false;
			},
			1000,
			() => {
				t += 400;
			},
			() => t,
		);
		expect(r.met).toBe(false);
		expect(r.elapsedMs).toBeGreaterThanOrEqual(1000);
		expect(r.line).toContain("label=probe limit_ms=1000");
		expect(r.line.endsWith("met=false")).toBe(true);
		expect(calls).toBe(4);
	});

	test("the harness logs every waitFor, the probe wait and the window count", () => {
		const wait = source.slice(
			source.indexOf("function waitFor("),
			source.indexOf("function verifyPids("),
		);
		expect(wait).toContain("timedWait(label, check, ms, () => sleep(250))");
		expect(wait).toContain("console.log(result.line)");
		const probe = source.slice(
			source.indexOf("function waitForProbe("),
			source.indexOf("function waitFor("),
		);
		expect(probe).toContain(
			"RAN|runtime-wait|label=probe-completion limit_ms=${timeoutMs}",
		);
		for (const label of [
			"launch-pid",
			"front-check",
			"browser-closed",
			"link-marker",
		])
			expect(source).toContain(`"${label}"`);
		expect(source).toContain("RAN|runtime-wait|label=window-count");
	});
});
