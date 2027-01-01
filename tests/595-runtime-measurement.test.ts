// What a number of the runtime runner must mean: the print is timed until the
// terminal has read it, a failed or missing step gives no number, 10 panes
// stay usable, an unfocused window or other work on the Mac is refused, and a
// comparison never names a winner while the ranges overlap.
// Nothing here launches an app: the pane shells run in a pty of this test.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { appSizes } from "../scripts/rebuild/80-app-size";
import {
	alive,
	footprintMiB,
	measuredApp,
	mergeLaunch,
	onlyCopyProblem,
	openArguments,
	parseUsage,
	promptLatency,
	RUNTIME_CONFIG,
	requireSigningWord,
	runtimeOpenEnv,
	sharedVerifyCopy,
	sidesOf,
	stockMetric,
	wakeupRate,
	writeRuntimeConfig,
} from "../scripts/rebuild/83-app-runtime";
import { integrationOf, timeShell } from "../scripts/rebuild/84-shell-startup";
import {
	DISK_FLOOR_EXIT,
	DISK_WATCHDOG,
} from "../scripts/rebuild/lib/disk-guard";
import {
	type Fixture,
	makeFixture,
} from "../scripts/rebuild/lib/fixture-shell";
import { mustPlistValue, plistValue } from "../scripts/rebuild/lib/host";
import {
	fixtureEnvironment,
	SHARED_MAC_ENV,
} from "../scripts/rebuild/lib/isolated-launch";
import {
	compare,
	cpuLimiter,
	type MeasuredRun,
	notAMeasurement,
	parseOptions,
	reportLines,
	rotation,
	runFile,
	type Subject,
	summaryOf,
} from "../scripts/rebuild/lib/measure";
import { SPLITS } from "../scripts/rebuild/lib/run-guard-script";
import {
	absentLines,
	automationRefusal,
	BASHRC,
	focusProblem,
	frontSamples,
	frontWindow,
	keyLatencies,
	keyValues,
	launchPreferences,
	paneConfig,
	paneEvent,
	scrollRate,
	splitTrace,
	stampMs,
	sweepWait,
	variantsFor,
	ZSHRC,
} from "../scripts/rebuild/lib/runtime-workload";
import { expectGone } from "./fixtures/sessions-remote-harness";

const scratch = mkdtempSync(join(tmpdir(), "yen-595-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

interface Pane {
	out: string;
	proc: Bun.Subprocess;
	/** Bytes the terminal had read when it answered the cursor query. */
	readAtQuery: number;
}

/** One zsh of the runtime fixture in a pty, and a terminal that reads `perMs` bytes a millisecond. */
function pane(
	file: string,
	options: {
		answers?: boolean;
		cols?: number;
		out?: string;
		perMs?: number;
		keys?: string;
	} = {},
): Pane {
	const home = mkdtempSync(join(scratch, "pane-"));
	const out = options.out ?? join(home, "out");
	mkdirSync(out, { recursive: true });
	writeFileSync(join(home, ".zshrc"), ZSHRC);
	let read = 0;
	let paced = 0;
	const state: Pane = {
		out,
		proc: undefined as unknown as Bun.Subprocess,
		readAtQuery: 0,
	};
	const decoder = new TextDecoder();
	state.proc = Bun.spawn(["/bin/zsh", "-i"], {
		env: {
			BUD_KEYS: String(options.keys?.length ?? 0),
			BUD_OUT: out,
			BUD_SCROLL_FILE: file,
			BUD_SCROLL_REPEAT: "2",
			BUD_WAIT_S: "3",
			HOME: home,
			PATH: "/usr/bin:/bin",
			TERM: "xterm-256color",
			ZDOTDIR: home,
		},
		terminal: {
			cols: options.cols ?? 120,
			rows: 36,
			data(terminal, chunk) {
				read += chunk.length;
				if (options.perMs) {
					paced += chunk.length / options.perMs;
					const whole = Math.floor(paced);
					Bun.sleepSync(whole);
					paced -= whole;
				}
				if (options.answers === false) return;
				if (!decoder.decode(chunk).includes("\u001b[6n")) return;
				state.readAtQuery = read;
				terminal.write("\u001b[36;1R");
				if (options.keys) terminal.write(options.keys);
			},
		},
	});
	return state;
}

/** End a shell of these tests, whatever it runs by now. */
async function end(shell: Bun.Subprocess): Promise<void> {
	shell.kill("SIGKILL");
	await shell.exited;
}

async function appears(path: string, ms = 20_000): Promise<void> {
	const end = Date.now() + ms;
	while (!existsSync(path)) {
		if (Date.now() > end) throw new Error(`${path} never appeared`);
		await Bun.sleep(20);
	}
}

const LINES = `${"x".repeat(79)}\n`.repeat(13_000);

describe("the print a scroll rate comes from", () => {
	test("ends when the terminal has read all of it, not when the shell has written it", async () => {
		const file = join(scratch, "print.txt");
		writeFileSync(file, LINES);
		const slow = pane(file, { perMs: 2000 });
		await appears(join(slow.out, "prompt"));
		writeFileSync(join(slow.out, "go-scroll"), "");
		await appears(join(slow.out, "done"));
		await end(slow.proc);
		const bytes = LINES.length * 2;
		expect(slow.readAtQuery).toBeGreaterThanOrEqual(bytes);
		const rate = scrollRate(
			readFileSync(join(slow.out, "scroll.txt"), "utf8"),
			LINES.length,
			2,
		);
		// The terminal reads 2000 bytes a millisecond, so no rate can pass that.
		expect(rate * 1048576).toBeLessThan(2000 * 1000);
		expect(rate).toBeGreaterThan(0);
	}, 60_000);

	test("a print that failed, or that the terminal never confirmed, gives no rate", async () => {
		const missing = pane(join(scratch, "absent.txt"));
		await appears(join(missing.out, "prompt"));
		writeFileSync(join(missing.out, "go-scroll"), "");
		await appears(join(missing.out, "done"));
		await end(missing.proc);
		const file = join(scratch, "short.txt");
		writeFileSync(file, "x\n");
		const silent = pane(file, { answers: false });
		await appears(join(silent.out, "prompt"));
		writeFileSync(join(silent.out, "go-scroll"), "");
		await appears(join(silent.out, "done"));
		await end(silent.proc);
		for (const p of [missing, silent])
			expect(() =>
				scrollRate(readFileSync(join(p.out, "scroll.txt"), "utf8"), 2, 2),
			).toThrow("the print");
	}, 60_000);

	test("a rate needs both times, every repeat and the file's size", () => {
		const text = "start=10.0\nend=12.0\nrepeat=2\nstatus=ok\n";
		expect(scrollRate(text, 1048576, 2)).toBe(1);
		for (const bad of [
			"",
			text.replace("repeat=2", "repeat=1"),
			text.replace("status=ok", "status=cat"),
			text.replace("end=12.0", "end=10.0"),
			text.replace("end=12.0\n", ""),
		])
			expect(() => scrollRate(bad, 1048576, 2)).toThrow("the print");
		expect(() => scrollRate(text, 0, 2)).toThrow("the print");
	});
});

describe("the shells of a pane", () => {
	test("the first zsh stamps its prompt and records each key; a later one only checks in", async () => {
		const file = join(scratch, "one.txt");
		writeFileSync(file, "x\n");
		const before = Date.now();
		const first = pane(file, { keys: "aaa" });
		await appears(join(first.out, "prompt"));
		const at = stampMs(join(first.out, "prompt"));
		expect(at).toBeGreaterThan(before - 1);
		expect(at).toBeLessThan(Date.now() + 1);
		writeFileSync(join(first.out, "go-scroll"), "");
		await appears(join(first.out, "done"));
		const keys = readFileSync(join(first.out, "keys.txt"), "utf8");
		expect(keys.trim().split("\n")).toHaveLength(3);
		const later = pane(file, { out: first.out });
		await appears(join(first.out, `pane-${later.proc.pid}`));
		expect(stampMs(join(first.out, "prompt"))).toBe(at);
		await end(first.proc);
		await end(later.proc);
	}, 60_000);

	test("a shell that a test ends is gone, though an interactive zsh ignores SIGTERM", async () => {
		const p = pane(join(scratch, "ended.txt"));
		await appears(join(p.out, "prompt"));
		// It waits for go-scroll, so it has not become a sleep yet.
		await end(p.proc);
		await expectGone(p.proc.pid);
	}, 60_000);

	test("the grid is the one the print ran in, not the one of the first prompt", async () => {
		const file = join(scratch, "grid.txt");
		writeFileSync(file, "x\n");
		const p = pane(file, { cols: 49 });
		await appears(join(p.out, "prompt"));
		await Bun.sleep(300);
		p.proc.terminal?.resize(120, 36);
		writeFileSync(join(p.out, "go-scroll"), "");
		await appears(join(p.out, "done"));
		await end(p.proc);
		expect(keyValues(readFileSync(join(p.out, "shell.txt"), "utf8"))).toEqual({
			columns: "120",
			lines: "36",
		});
	}, 60_000);

	test("bash stamps its first prompt from the fixture's startup file and reads no other", async () => {
		const home = mkdtempSync(join(scratch, "bash-"));
		const out = join(home, "out");
		mkdirSync(out);
		writeFileSync(join(home, "bashrc"), BASHRC);
		for (const name of [".bashrc", ".bash_profile"])
			writeFileSync(join(home, name), `: > "${out}/operator-file-read"\n`);
		const proc = Bun.spawn(["/bin/bash", "--rcfile", join(home, "bashrc")], {
			env: { BUD_OUT: out, HOME: home, PATH: "/usr/bin:/bin", TERM: "xterm" },
			terminal: { cols: 120, rows: 36 },
		});
		await appears(join(out, "prompt"));
		await end(proc);
		expect(existsSync(join(out, "operator-file-read"))).toBe(false);
		expect(existsSync(join(home, ".bash_history"))).toBe(false);
	}, 30_000);

	test("a missing stamp is no time", () => {
		expect(() => stampMs(join(scratch, "no-stamp"))).toThrow("no-stamp");
	});
});

describe("the keys", () => {
	const sent = "0 1000000 1002000 ok\n1 2000000 2002000 ok\n";
	test("each latency is the read of a key after its own send", () => {
		const [first, second] = keyLatencies("1.004 a\n2.006 a\n", sent, 2);
		expect(first).toBeCloseTo(4, 6);
		expect(second).toBeCloseTo(6, 6);
	});
	test("a lost, refused, stray or early key fails", () => {
		for (const [read, send] of [
			["1.004 a\n", sent],
			["1.004 a\ntimeout\n", sent],
			["1.004 a\n2.006 q\n", sent],
			["0.999 a\n2.006 a\n", sent],
			["1.004 a\n2.006 a\n", sent.replace("2002000 ok", "2002000 error")],
		] as const)
			expect(() => keyLatencies(read, send, 2)).toThrow("key");
	});
});

describe("split diagnostics", () => {
	const off = variantsFor("as-is").find((v) => v.shell === "bash");
	const on = variantsFor("verify").find((v) => v.shell === "bash");
	if (!off || !on) throw new Error("missing Bash launch");
	const events = [
		paneEvent("0 1000 1030 ok", "pane-20", 1100),
		paneEvent("0 1200 1210 ok", "pane-21", 1270),
		paneEvent("0 1300 1400 ok", "pane-22", 1350),
	];
	const rows = ["20 1010 1020", "21 1220 1250", "22 1310 1330"];

	test("the first split stays first, even when the reply comes after creation or the prompt", () => {
		expect(splitTrace(off, events, rows.join("\n")).splits).toEqual([
			{
				split: 1,
				pid: 20,
				requestUs: 1000,
				replyUs: 1030,
				loginUs: 1010,
				shellUs: 1020,
				promptUs: 1100,
			},
			{
				split: 2,
				pid: 21,
				requestUs: 1200,
				replyUs: 1210,
				loginUs: 1220,
				shellUs: 1250,
				promptUs: 1270,
			},
			{
				split: 3,
				pid: 22,
				requestUs: 1300,
				replyUs: 1400,
				loginUs: 1310,
				shellUs: 1330,
				promptUs: 1350,
			},
		]);
		expect(splitTrace(on, events, null).splits).toEqual(
			events.map((e, i) => ({ split: i + 1, ...e })),
		);
	});

	test("the run file keeps split order, both medians and the readings for each session setting", () => {
		const side = subject("split", [1]);
		const round = {
			...measured(0, 0, { values: {} }),
			splitTraces: [] as ReturnType<typeof splitTrace>[],
		};
		const blank = {
			values: {},
			cores: { "pane-first-prompt-bash": { yen: 1 } },
			receipt: "",
			busy: [],
			shape: "",
		};
		expect(() => mergeLaunch(round, blank, on, true)).toThrow("coverage");
		const withSessions = splitTrace(on, events, null);
		const without = variantsFor("verify").find(
			(v) => v.shell === "bash" && !v.sessions,
		);
		if (!without) throw new Error("missing sessions-off Bash");
		const noSessions = splitTrace(
			without,
			events.map((e) => ({ ...e, promptUs: e.promptUs + 10 })),
			rows.join("\n"),
		);
		mergeLaunch(
			round,
			{ ...blank, values: {}, splitTrace: withSessions },
			on,
			true,
		);
		mergeLaunch(
			round,
			{ ...blank, values: {}, splitTrace: noSessions },
			without,
			true,
		);
		side.runs = [round];
		const file = runFile(session([side]));
		expect(file.subjects.split?.runs[0]).toMatchObject({
			splitTraces: [withSessions, noSessions],
			values: {
				"pane-first-prompt-bash": 0.07,
				"pane-first-prompt-bash-sessions-off": 0.08,
			},
			cores: {
				"pane-first-prompt-bash": { yen: 1 },
				"pane-first-prompt-bash-sessions-off": { yen: 1 },
			},
		});
		expect(() =>
			mergeLaunch(
				round,
				{ ...blank, values: {}, splitTrace: withSessions },
				on,
				true,
			),
		).toThrow("duplicate");
	});

	test("invalid, missing, duplicated and mismatched evidence fails", () => {
		for (const text of [
			"",
			"0 0 1010 ok",
			"0 1000 999 ok",
			"0 1000 1050 error",
			"1 1000 1050 ok",
			"0 1000 30001000 ok",
			"0 1000 1001 ok\n0 1002 1003 ok",
		])
			expect(() => paneEvent(text, "pane-20", 1100)).toThrow();
		for (const prompt of [NaN, 999, 1000, 30001000])
			expect(() => paneEvent("0 1000 1010 ok", "pane-20", prompt)).toThrow();
		expect(() => paneEvent("0 1000 1010 ok", "pane-x", 1100)).toThrow();
		for (const row of [
			"",
			"21 1010 1020",
			"20 990 1020",
			"20 1020 1010",
			"20 1010 1101",
			"20 1010 1020 extra",
		])
			expect(() =>
				splitTrace(off, events, [row, ...rows.slice(1)].join("\n")),
			).toThrow();
		expect(() => splitTrace(off, events, null)).toThrow();
		expect(() => splitTrace(off, events, rows.slice(1).join("\n"))).toThrow();
		expect(() => splitTrace(on, events, rows.join("\n"))).toThrow();
		expect(() => splitTrace(on, [...events].reverse(), null)).toThrow();
		expect(() =>
			splitTrace(
				on,
				events.map((e) => ({ ...e, pid: 20 })),
				null,
			),
		).toThrow();
		expect(() => splitTrace(on, events.slice(1), null)).toThrow();
	});
});

describe("the launches of one run", () => {
	test("YEN prints with sessions on and off in each pane style, and stock Ghostty once", () => {
		const yen = variantsFor("verify");
		expect(
			yen
				.filter((v) => v.shell === "zsh" && !v.tabs)
				.map((v) => `${v.sessions ? "on" : "off"} ${v.pane}`)
				.sort(),
		).toEqual([
			"off comfortable",
			"off compact",
			"on comfortable",
			"on compact",
		]);
		for (const copy of ["verify", "as-is"] as const) {
			const variants = variantsFor(copy);
			const modes = copy === "verify" ? [true, false] : [false];
			for (const shell of ["zsh", "bash"]) {
				const splits = variants.filter(
					(v) => v.shell === shell && (v.full || v.shell === "bash"),
				);
				expect(splits).toEqual(
					modes.map((sessions, i) =>
						expect.objectContaining({
							sessions,
							pane: "comfortable",
							suffix: i === 0 ? "" : "-sessions-off",
						}),
					),
				);
			}
		}
		expect(
			variantsFor("as-is").filter((v) => v.shell === "zsh" && !v.tabs),
		).toHaveLength(1);
	});

	test("each app idles once with hidden tabs, apart from the launch that opens 10 panes", () => {
		for (const copy of ["verify", "as-is"] as const) {
			const tabs = variantsFor(copy).filter((v) => v.tabs);
			expect(tabs).toEqual([
				expect.objectContaining({
					full: false,
					sessions: copy === "verify",
					shell: "zsh",
					suffix: "-5-tabs",
				}),
			]);
		}
	});

	test("a bash pane runs with the fixture's startup file, because login resets HOME", () => {
		const bash = variantsFor("verify").find((v) => v.shell === "bash");
		if (!bash) throw new Error("no bash launch");
		expect(paneConfig(bash, "/tmp/yp1-abcdef")).toContain(
			"command = direct:/bin/bash --rcfile /tmp/yp1-abcdef/bashrc\n",
		);
	});

	test("the launch is a user's: in front, with the app's own first window", () => {
		const args = openArguments("/w/Measured.app", ["--env", "A=b"], "/w/run");
		expect(args).not.toContain("-g");
		expect(args.slice(0, 3)).toEqual(["-n", "-a", "/w/Measured.app"]);
	});

	test("the 9 splits give 10 panes, none smaller than a sixteenth of the window", () => {
		// AppleScript counts the panes of a window from its split tree, left to right.
		const areas = [1];
		for (const split of SPLITS) {
			const command =
				/^split terminal (\d) of window 1 direction (?:right|down)$/;
			const at = Number(command.exec(split)?.[1]) - 1;
			const half = (areas[at] as number) / 2;
			expect(half).toBeGreaterThan(0);
			areas.splice(at, 1, half, half);
		}
		expect(areas).toHaveLength(10);
		expect(Math.min(...areas)).toBeGreaterThanOrEqual(1 / 16);
	});
});

describe("the operator's own YEN checks its sessions every 10 minutes", () => {
	const log = (...at: number[]) =>
		at
			.map(
				(t) =>
					`[${t}] [info] (default): client connected fd=10 total=2\n[${t}] [info] (default): client disconnected fd=10 remaining=1\n`,
			)
			.join("");
	const logs = [log(400, 1000), log(1001), "[1300] [debug] (page_list): x\n"];
	test("a launch that would meet the next check waits until it is over", () => {
		expect(sweepWait(logs, 1100, 180)).toBe(0);
		expect(sweepWait(logs, 1385, 180)).toBe(0);
		// Measured: one check came 29 s before its 10 minutes were over.
		expect(sweepWait(logs, 1392, 180)).toBe(1621 - 1392);
		expect(sweepWait(logs, 1430, 180)).toBe(1621 - 1430);
		expect(sweepWait(logs, 1610, 180)).toBe(11);
	});
	test("no wait without a session, or when the checks have ended", () => {
		expect(sweepWait([], 1500, 180)).toBe(0);
		expect(sweepWait(["[1300] [debug] x\n"], 1500, 180)).toBe(0);
		expect(sweepWait(logs, 1621, 180)).toBe(0);
	});
});

describe("the window stays in front", () => {
	const front = "front=1\n".repeat(20);
	test("only an unbroken watch passes", () => {
		expect(focusProblem(front, 10)).toBe("");
		const away =
			"front=0 the app Mail\nfront=0 the app Mail\nfront=0 a locked screen\n";
		expect(focusProblem(`${front}${away}${front}`, 10)).toContain(
			"3 of 43 samples (the app Mail, a locked screen)",
		);
		expect(focusProblem("", 10)).toContain("0 samples");
		expect(focusProblem("front=1\nfront=1\n", 10)).toContain("2 samples");
	});
});

// 1.313 opens its setup window at the floating level over the terminal on a
// first launch and takes the focus, so the terminal idles unfocused and its
// memory and wakeups are not those of a window in use.
describe("the window in front is the terminal window the run opened", () => {
	const app = { name: "Measured", pid: 42 };
	const terminal = { alpha: 1, id: 7, layer: 0, owner: "Measured", pid: 42 };
	const reading = (windows: object[], change: object = {}) =>
		`${JSON.stringify({ app, locked: false, windows, ...change })}\n`;
	const samples = (text: string) => frontSamples(text, 42, 7);

	test("the terminal window alone, or over other apps' windows, is in front", () => {
		const other = { ...terminal, id: 9, owner: "Mail", pid: 50 };
		expect(samples(reading([terminal, other]).repeat(2))).toBe(
			"front=1\nfront=1\n",
		);
	});

	test("a floating or a normal window of the app above it is not the terminal", () => {
		for (const layer of [0, 3, 8]) {
			const setup = { ...terminal, id: 8, layer };
			const text = samples(reading([setup, terminal]));
			expect(text).toStartWith("front=0 another window of the app");
			expect(focusProblem(text, 0)).toContain("1 of 1 samples");
		}
	});

	test("the app's menu bar item and an invisible window cover nothing", () => {
		const item = { ...terminal, id: 8, layer: 25 };
		const hidden = { ...terminal, alpha: 0, id: 9, layer: 3 };
		expect(samples(reading([item, hidden, terminal]))).toBe("front=1\n");
	});

	test("another app, its window, a locked screen or a closed terminal window is named", () => {
		const mail = { ...terminal, id: 9, owner: "Mail", pid: 50 };
		for (const [text, reason] of [
			[reading([mail, terminal]), "a window of Mail"],
			[reading([terminal], { app: { name: "Mail", pid: 50 } }), "the app Mail"],
			[reading([terminal], { locked: true }), "a locked screen"],
			[reading([{ ...terminal, id: 8 }]), "no terminal window"],
		] as const)
			expect(samples(text)).toBe(`front=0 ${reason}\n`);
	});

	test("a reading still being written is left out", () => {
		const whole = reading([terminal]);
		expect(samples(whole + whole.slice(0, 20))).toBe("front=1\n");
	});

	test("a YEN launch has the setup marked as done, and its sessions and pane style", () => {
		const compact = variantsFor("verify").find(
			(v) => v.key === "compact-sessions-off",
		);
		if (!compact) throw new Error("no compact launch");
		// The names are those the 1.313 source reads.
		expect(launchPreferences(compact)).toEqual([
			["com.yenchat.yen.persistentSessions", "-bool", "false"],
			["com.yenchat.yen.paneStyle", "-string", "compact"],
			["com.yenchat.yen.hasCompletedSetup", "-bool", "true"],
		]);
	});
});

describe("the two kinds of pane of one YEN app", () => {
	const yen = { app: "/w/YEN.app", name: "yen-2.000" };
	const stock = { app: "/w/Ghostty.app", name: "ghostty-1.4.0" };
	const linked = () => true;

	test("are two sides of one app, each with its own preference and name", () => {
		const sides = sidesOf([yen, stock], true, linked);
		expect(sides).toEqual([
			{ ...yen, name: "yen-2.000-direct", panes: "direct" },
			{ ...yen, name: "yen-2.000-engine", panes: "engine" },
			stock,
		]);
		const [variant] = variantsFor("verify");
		if (!variant) throw new Error("no launch");
		const chosen = (panes?: "direct" | "engine") =>
			launchPreferences(variant, panes).filter(
				([name]) => name === "YENDirectPanes",
			);
		expect(chosen("direct")).toEqual([["YENDirectPanes", "-bool", "true"]]);
		expect(chosen("engine")).toEqual([["YENDirectPanes", "-bool", "false"]]);
		expect(chosen()).toEqual([]);
	});

	test("are refused for an app that links no direct pane, which would measure the engine twice", () => {
		expect(() => sidesOf([yen, stock], true, () => false)).toThrow(
			"links no direct pane",
		);
		expect(sidesOf([yen, stock], false, () => false)).toEqual([yen, stock]);
	});
});

test("a YEN app is not signed without the operator's word", () => {
	const yen = { process: "yenverify", domain: "d", copy: "verify" } as const;
	const stock = { process: "ghostty", domain: "g", copy: "as-is" } as const;
	expect(() => requireSigningWord([stock, yen], [])).toThrow("--may-sign");
	expect(() => requireSigningWord([stock, yen], ["--may-sign"])).not.toThrow();
	expect(() => requireSigningWord([stock], [])).not.toThrow();
});

test("the window in front after a new tab is the app's first one in the reading", () => {
	const window = { alpha: 1, id: 7, layer: 0, owner: "Measured", pid: 42 };
	const reading = (...windows: object[]) =>
		`${JSON.stringify({ app: { name: "Measured", pid: 42 }, locked: false, windows })}\n`;
	const item = { ...window, id: 3, layer: 25 };
	const tab = { ...window, id: 9 };
	expect(frontWindow(reading(window) + reading(item, tab, window), 42)).toBe(9);
	expect(() => frontWindow(reading(item), 42)).toThrow("no terminal window");
	expect(() => frontWindow("", 42)).toThrow("no reading");
});

// Only the operator may answer the system's question whether the terminal may
// control an app, so the runner never sends the event that raises it.
describe("the permission to control an app", () => {
	test("is granted, or absent with its reason, and any other answer is no answer", () => {
		expect(automationRefusal("permission=0\n")).toBe("");
		expect(automationRefusal("permission=-1744\n")).toContain("not given");
		expect(automationRefusal("permission=-1743\n")).toContain("refused");
		for (const text of ["", "permission=\n", "permission=-600\n"])
			expect(() => automationRefusal(text)).toThrow("permission");
	});

	test("without it the output names each number that is missing, and no other", () => {
		const metrics = (copy: "verify" | "as-is") =>
			absentLines("app", "why", copy).map((line) => {
				expect(line).toStartWith("ABSENT|app|");
				expect(line).toEndWith("|why");
				return line.split("|")[2];
			});
		const events = [
			"key-latency-send-key",
			"pane-first-prompt-zsh",
			"memory-10-panes",
			"pane-first-prompt-bash",
			"idle-cpu-5-tabs",
			"idle-wakeups-5-tabs",
			"memory-5-tabs",
		];
		expect(metrics("as-is")).toEqual(events);
		expect(metrics("verify")).toEqual([
			...events,
			"memory-sessions-10-panes",
			"key-latency-send-key-sessions-off",
			"pane-first-prompt-zsh-sessions-off",
			"memory-10-panes-sessions-off",
			"pane-first-prompt-bash-sessions-off",
		]);
	});

	test("no event is sent before it is known, the quit included", () => {
		const source = readFileSync(
			join(import.meta.dir, "../scripts/rebuild/83-app-runtime.ts"),
			"utf8",
		);
		const body = (name: string) => {
			const start = source.indexOf(`function ${name}(`);
			expect(start, name).toBeGreaterThan(0);
			return source.slice(start, source.indexOf("\n}\n", start));
		};
		for (const [name, event] of [
			["keyStep", '"keys"'],
			["openPanes", '"keys"'],
			["splitStep", "openPanes("],
			["tabStep", "openPanes("],
			["stopCopy", '"osascript"'],
		] as const) {
			const asked = body(name).indexOf("state.mayScript");
			expect(asked, name).toBeGreaterThan(0);
			expect(asked, name).toBeLessThan(body(name).indexOf(event));
		}
		expect(body("oneRun")).toContain("mayScript: false");
	});
});

// The real probe, with no app: a script that names none, a pid that does not
// run, and a watch of this test's own process, which has no window.
describe("the probe", () => {
	const probe = join(scratch, "runtime-probe");
	beforeAll(() => {
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				...["swiftc", "-module-cache-path", join(scratch, "modules")],
				...["-o", probe],
				join(import.meta.dir, "../scripts/rebuild/lib/runtime-probe.swift"),
			],
			{ encoding: "utf8" },
		);
		expect(built.status, built.stderr).toBe(0);
	}, 240_000);
	const ask = (...args: string[]) =>
		spawnSync(probe, args, { encoding: "utf8", timeout: 15_000 });

	test("an event with no answer ends at its limit and says so", () => {
		const late = ask("keys", "delay 60", "1", "0", "500");
		expect(late.status).toBe(3);
		expect(late.stderr).toContain("no answer in 500 ms");
		const quick = ask("keys", "return 1", "2", "0", "10000");
		expect(quick.status).toBe(0);
		expect(quick.stdout.trim().split("\n")).toHaveLength(2);
	}, 60_000);

	test("a pane needs its own login parent under the measured app", async () => {
		const child = Bun.spawn(["/bin/sleep", "60"]);
		try {
			expect(child.exitCode).toBeNull();
			for (const pids of [
				[child.pid],
				[child.pid, child.pid],
				[process.pid],
				[2 ** 30],
			]) {
				const refused = ask("births", String(process.pid), ...pids.map(String));
				expect(refused.status).toBe(1);
				expect(refused.stdout).toBe("");
			}
		} finally {
			child.kill();
			await child.exited;
		}
	});

	test("the permission for a process that does not run is no answer", () => {
		const gone = ask("permission", String(2 ** 30), "10000");
		expect(gone.stdout).toBe("permission=-600\n");
		expect(() => automationRefusal(gone.stdout)).toThrow("-600");
	}, 60_000);

	test("the question to the person is raised only for a process that runs", () => {
		const gone = ask("ask", String(2 ** 30), "10000");
		expect(gone.stdout).toBe("permission=-600\n");
	}, 60_000);

	test("the watch gives readings the runner can judge", async () => {
		const watch = Bun.spawn([probe, "watch"], { stdout: "pipe" });
		let text = "";
		const decoder = new TextDecoder();
		for await (const chunk of watch.stdout) {
			text += decoder.decode(chunk, { stream: true });
			if (text.includes("\n")) break;
		}
		watch.kill();
		const seen = frontSamples(text, process.pid, 1);
		expect(seen).toStartWith("front=0 ");
	}, 60_000);
});

const measured = (
	index: number,
	value: number,
	extra: Partial<MeasuredRun> = {},
): MeasuredRun => ({
	index,
	reported: true,
	load_before: [1, 1, 1],
	load_after: [1, 1, 1],
	busy_cores: [0.5],
	cores: {},
	values: { "launch-first-window": value },
	receipt: "",
	...extra,
});

function subject(name: string, values: number[]): Subject {
	const app = join(scratch, `${name}.app`);
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	writeFileSync(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>yen</string><key>CFBundleIdentifier</key><string>com.yenchat.yen</string><key>CFBundleShortVersionString</key><string>${name}</string></dict></plist>\n`,
	);
	writeFileSync(join(app, "Contents/MacOS/yen"), name);
	return {
		app,
		limiters: {
			"launch-first-window": { limiter: "CPU in yen", evidence: "1 core" },
		},
		name,
		runs: values.map((v, i) => measured(i, v)),
	};
}

const session = (subjects: Subject[], smoke = false) => ({
	kind: "runtime" as const,
	maxBusy: 2,
	notes: [],
	script: "scripts/rebuild/83-app-runtime.ts",
	smoke,
	subjects,
});

describe("a signal", () => {
	test("ends the wait, lets the cleanup run to its end, and names itself in the exit code", async () => {
		const lib = join(import.meta.dir, "../scripts/rebuild/lib/interrupt.ts");
		const script = join(scratch, "signal.ts");
		writeFileSync(
			script,
			`import { failureExitCode, pause, uninterrupted, watchSignals } from ${JSON.stringify(lib)};
watchSignals();
try {
	console.log("waiting");
	await pause(20_000);
	console.log("waited");
} catch (error) {
	await uninterrupted(() => pause(300));
	console.log("cleaned after " + (error as Error).message);
	process.exit(failureExitCode());
}
`,
		);
		const proc = Bun.spawn([process.execPath, script], { stdout: "pipe" });
		const reader = proc.stdout.getReader();
		const decoder = new TextDecoder();
		let text = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			text += decoder.decode(value);
			if (text === "waiting\n") proc.kill("SIGINT");
		}
		expect(text).toBe("waiting\ncleaned after stopped by SIGINT\n");
		expect(await proc.exited).toBe(130);
	}, 20_000);
});

describe("a comparison", () => {
	const s = (...range: [number, number]) => ({
		median: (range[0] + range[1]) / 2,
		range,
		runs: 5,
	});
	test("names a side only when the ranges do not meet", () => {
		expect(compare(s(1, 2), s(3, 4), false).verdict).toBe("better");
		expect(compare(s(1, 2), s(3, 4), true).verdict).toBe("worse");
		expect(compare(s(5, 6), s(3, 4), false).verdict).toBe("worse");
		expect(compare(s(1, 3), s(3, 4), false).verdict).toBe("inconclusive");
		expect(compare(s(2, 2), s(2, 2), false).verdict).toBe("equal");
		expect(compare(s(2, 2.5), s(2, 2.5), false).verdict).toBe("inconclusive");
	});

	test("compares the first app with each other one in the file, with the run count and range", () => {
		const file = runFile(
			session([
				subject("2.000", [1, 2, 3, 2, 2]),
				subject("1.313", [7, 8, 9, 8, 8]),
				subject("stock", [3, 4, 5, 4, 4]),
			]),
		);
		expect(file.label).toBe("measured");
		expect(
			file.comparisons.map((c) => [c.subject, c.against, c.verdict]),
		).toEqual([
			["2.000", "1.313", "better"],
			["2.000", "stock", "inconclusive"],
		]);
		expect(file.subjects["1.313"]?.summary["launch-first-window"]).toEqual({
			median: 8,
			range: [7, 9],
			runs: 5,
		});
	});

	test("matches each sessions-off split with the same mode in YEN and the only mode in stock", () => {
		const direct = subject("direct", [1]);
		const engine = subject("engine", [1]);
		const stock = subject("stock", [1]);
		const base = { "pane-first-prompt-bash": 10, "pane-first-prompt-zsh": 10 };
		const both = {
			...base,
			"pane-first-prompt-bash-sessions-off": 5,
			"pane-first-prompt-zsh-sessions-off": 5,
		};
		for (const run of [...direct.runs, ...engine.runs]) run.values = both;
		for (const run of stock.runs) run.values = base;
		const file = runFile({
			...session([direct, engine, stock]),
			standIn: stockMetric,
		});
		for (const shell of ["bash", "zsh"]) {
			const name = `pane-first-prompt-${shell}`;
			const pairs = file.comparisons.filter(
				(c) => c.metric === `${name}-sessions-off`,
			);
			expect(
				pairs.map((c) => [c.against, c.against_metric ?? c.metric, c.ratio]),
			).toEqual([
				["engine", `${name}-sessions-off`, 1],
				["stock", name, 0.5],
			]);
		}
	});

	test("key comparisons require the one-frame delay to measure slower", () => {
		const keys = {
			...session([
				subject("direct", [1, 2, 3, 2, 2]),
				subject("stock", [7, 8, 9, 8, 8]),
			]),
			kind: "keys" as const,
			script: "scripts/rebuild/146-key-screen.ts",
			delayControlHeld: false,
		};
		const verdicts = (m: typeof keys) => [
			runFile(m).comparisons[0]?.verdict,
			reportLines(m)
				.find((line) => line.startsWith("VERDICT|"))
				?.split("|")[3],
		];
		expect(verdicts(keys)).toEqual(["inconclusive", "inconclusive"]);
		expect(verdicts({ ...keys, delayControlHeld: true })).toEqual([
			"better",
			"better",
		]);
		expect(verdicts({ ...keys, smoke: true })).toEqual([
			"not a measurement",
			"not a measurement",
		]);
	});

	test("a metric with no limiter decides nothing", () => {
		const bare = subject("2.000", [1, 1, 1, 1, 1]);
		bare.limiters = {};
		const file = runFile(session([bare, subject("1.313", [7, 8, 9, 8, 8])]));
		expect(file.comparisons[0]).toMatchObject({
			reason: "no limiter is named",
			verdict: "inconclusive",
		});
	});

	test("a smoke run, or one that shared the Mac with other work, is not a measurement", () => {
		const two = () => [
			subject("2.000", [1, 1, 1, 1, 1]),
			subject("1.313", [7, 8, 9, 8, 8]),
		];
		expect(notAMeasurement(session(two()))).toBe("");
		const smoke = runFile(session(two(), true));
		expect(smoke.label).toBe("not a measurement");
		expect(smoke.comparisons[0]?.verdict).toBe("not a measurement");
		const loaded = two();
		(loaded[1]?.runs[3] as MeasuredRun).busy_cores = [0.4, 9];
		const file = runFile(session(loaded));
		expect(file.label).toBe("not a measurement");
		expect(file.reason).toContain("9");
		const unknown = two();
		(unknown[0]?.runs[0] as MeasuredRun).busy_cores = [];
		expect(notAMeasurement(session(unknown))).toContain("no reading");
	});

	test("each app starts a round as often as the others", () => {
		expect([0, 1, 2, 3].map((round) => rotation(3, round))).toEqual([
			[0, 1, 2],
			[1, 2, 0],
			[2, 0, 1],
			[0, 1, 2],
		]);
	});

	test("the limiter is the process that fills a core, or waiting when none does", () => {
		expect(cpuLimiter({ yen: 1.1, zmx: 0.3 }).limiter).toBe(
			"CPU in yen: 1.1 cores",
		);
		expect(cpuLimiter({ yen: 0.2, zmx: 0.95 }).limiter).toBe(
			"CPU in zmx: 0.95 cores",
		);
		expect(cpuLimiter({ yen: 0.2 }).limiter).toContain("waiting");
		expect(() => cpuLimiter({})).toThrow("no process");
		expect(() => cpuLimiter({ yen: Number.NaN })).toThrow("yen");
	});
});

describe("the size runner's input", () => {
	test("a link to an app has the app's size, and an app with no executable is refused", () => {
		const app = subject("sized", []).app;
		const link = join(scratch, "link.app");
		symlinkSync(app, link);
		expect(appSizes(link)).toEqual(appSizes(app));
		rmSync(join(app, "Contents/MacOS/yen"));
		expect(() => appSizes(app)).toThrow("executable");
	});
});

// The measurement runners take app paths (`80-app-size.ts`,
// `83-app-runtime.ts`) and write one run file each: every run's values, the
// host load beside it and the run count. They replay no reference and hold no
// budget; the numbers of 1.313 are one committed record to compare with.
// Nothing here launches an app.
describe("the size and runtime runners", () => {
	const root = join(import.meta.dir, "..");
	const scratch = mkdtempSync(join(tmpdir(), "yen-595-size-"));
	afterAll(() => rmSync(scratch, { recursive: true, force: true }));

	function put(path: string, bytes: number | string): void {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, typeof bytes === "string" ? bytes : "x".repeat(bytes));
	}

	/** A bundle with an Info.plist that names its executable and identifier. */
	function bundle(
		name: string,
		executable: string,
		identifier: string,
	): string {
		const app = join(scratch, name);
		put(
			join(app, "Contents/Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${executable}</string><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleShortVersionString</key><string>9.9</string></dict></plist>\n`,
		);
		put(join(app, "Contents/MacOS", executable), 1000);
		return app;
	}

	describe("the size runner", () => {
		test("sums an app with bundled tools, each tool and the app without them", () => {
			const app = bundle("Tools.app", "yen", "com.yenchat.yen");
			put(join(app, "Contents/Frameworks/F.framework/F"), 200);
			put(join(app, "Contents/PlugIns/P.plugin/P"), 30);
			put(join(app, "Contents/Resources/terminfo"), 4);
			put(join(app, "Contents/Resources/bin/yen"), 5);
			put(join(app, "Contents/Resources/bin/zmx"), 7);
			const plist = readFileSync(join(app, "Contents/Info.plist")).length;
			expect(appSizes(app)).toEqual({
				"size-app": 1000 + 200 + 30 + 4 + 5 + 7 + plist,
				"size-app-executable": 1000,
				"size-app-without-tools": 1000 + 200 + 30 + 4 + plist,
				"size-frameworks": 200,
				"size-plugins": 30,
				"size-resources-other": 4,
				"size-tool-yen": 5,
				"size-tool-zmx": 7,
			});
		});

		test("measures an app that bundles no tools, plug-ins or frameworks", () => {
			const app = bundle("Plain.app", "ghostty", "com.mitchellh.ghostty");
			put(join(app, "Contents/Resources/terminfo"), 4);
			const sizes = appSizes(app);
			expect(sizes["size-frameworks"]).toBe(0);
			expect(sizes["size-plugins"]).toBe(0);
			expect(sizes["size-app"]).toBe(sizes["size-app-without-tools"] as number);
		});

		test("a path that is not an app bundle is refused", () => {
			mkdirSync(join(scratch, "Empty.app"), { recursive: true });
			expect(() => appSizes(join(scratch, "Empty.app"))).toThrow(
				"has no Contents/Info.plist",
			);
		});
	});

	test("a plist value is read, and an absent or empty one is no value", () => {
		const app = join(scratch, "Values.app");
		mkdirSync(join(app, "Contents"), { recursive: true });
		expect(plistValue(app, "YENCommit")).toBeNull();
		writeFileSync(
			join(app, "Contents/Info.plist"),
			'<plist version="1.0"><dict><key>YENCommit</key><string>abc1234</string><key>Empty</key><string></string></dict></plist>',
		);
		expect(plistValue(app, "YENCommit")).toBe("abc1234");
		expect(plistValue(relative(process.cwd(), app), "YENCommit")).toBe(
			"abc1234",
		);
		expect(mustPlistValue(app, "YENCommit")).toBe("abc1234");
		for (const key of ["Empty", "Absent"]) {
			expect(plistValue(app, key)).toBeNull();
			expect(() => mustPlistValue(app, key)).toThrow(`has no ${key}`);
		}
	});

	const run = (index: number, value: number, reported = true): MeasuredRun => ({
		index,
		reported,
		load_before: [index + 1, 1, 1],
		load_after: [index + 2, 1, 1],
		busy_cores: [0.5],
		cores: {},
		values: { metric: value },
		receipt: "",
	});

	describe("a run file", () => {
		test("holds every run with its load, the run count, and the median and range of the reported runs", () => {
			const runs = [run(0, 900, false), run(1, 3), run(2, 1), run(3, 2)];
			const file = runFile({
				kind: "runtime",
				script: "scripts/rebuild/83-app-runtime.ts",
				smoke: false,
				maxBusy: 2,
				subjects: [
					{
						name: "yen",
						app: bundle("Run.app", "yen", "com.yenchat.yen"),
						runs,
						limiters: {},
					},
				],
				notes: [],
			});
			const app = file.subjects.yen;
			expect(app?.runs).toEqual(runs);
			expect(app?.summary).toEqual({
				metric: { median: 2, range: [1, 3], runs: 3 },
			});
			expect(app?.host_load).toEqual({ one_minute_max: 5, one_minute_min: 2 });
			expect(app?.app).toMatchObject({
				executable: "yen",
				identifier: "com.yenchat.yen",
				version: "9.9",
			});
			expect(JSON.stringify(file)).not.toContain(scratch);
		});

		test("a value that one reported run lacks fails", () => {
			const short = { ...run(2, 1), values: {} };
			expect(() => summaryOf([run(1, 1), short])).toThrow("metric");
			expect(() => summaryOf([run(0, 1, false)])).toThrow("no reported run");
		});

		test("a measured run needs five runs, and a smoke run says so in the file", () => {
			expect(() => parseOptions(["--runs", "4"], "/w")).toThrow("--runs 5");
			expect(parseOptions(["--runs", "1", "--smoke"], "/w").smoke).toBe(true);
			expect(() => parseOptions(["--runs"], "/w")).toThrow(
				"--runs needs a value",
			);
		});
	});

	describe("the runtime runner's app", () => {
		test("a YEN app runs as the verify copy and a stock Ghostty as itself", () => {
			expect(measuredApp(bundle("Y.app", "yen", "com.yenchat.yen"))).toEqual({
				process: "yenverify",
				domain: "com.yenchat.yenverify",
				copy: "verify",
			});
			expect(
				measuredApp(bundle("G.app", "ghostty", "com.mitchellh.ghostty")),
			).toEqual({
				process: "ghostty",
				domain: "com.mitchellh.ghostty",
				copy: "as-is",
			});
		});

		test("any other app is refused", () => {
			expect(() =>
				measuredApp(bundle("O.app", "other", "com.example.other")),
			).toThrow("neither a YEN app nor a stock Ghostty");
		});

		test("the key step refuses when another copy of the app runs", () => {
			expect(onlyCopyProblem("ghostty", 4242, [4242])).toBe("");
			expect(onlyCopyProblem("ghostty", 4242, [4242, 5151])).toContain("5151");
			expect(onlyCopyProblem("ghostty", 4242, [])).toContain("none");
		});
	});

	describe("the first prompt, the idle readings and the panes", () => {
		test("a prompt before the process start, or no start time, fails", () => {
			expect(promptLatency(1_250, 1_000_000)).toBe(250);
			expect(() => promptLatency(10_000, 11_000_000)).toThrow("first prompt");
			expect(() => promptLatency(10_000, Number.NaN)).toThrow("first prompt");
			expect(() => promptLatency(10_000, 0)).toThrow("first prompt");
		});

		test("the wakeup rate is the counter's difference over the window", () => {
			expect(wakeupRate(100, 160, 30)).toBe(2);
			expect(() => wakeupRate(Number.NaN, 1, 30)).toThrow("wakeups");
			expect(() => wakeupRate(9, 1, 30)).toThrow("wakeups");
			expect(() => wakeupRate(1, 9, 0)).toThrow("wakeups");
		});

		test("the usage and footprint of a process that gave none fail", () => {
			const text =
				"pid=12 cpu_us=2500000 wakeups=7\npid=13 cpu_us=1 wakeups=0\n";
			expect(parseUsage(text, [13, 12])).toEqual([
				{ cpuSeconds: 0.000001, wakeups: 0 },
				{ cpuSeconds: 2.5, wakeups: 7 },
			]);
			expect(() => parseUsage(text, [14])).toThrow("pid 14");
			expect(() => parseUsage("no usage for pid 12\n", [12])).toThrow("pid 12");
			expect(footprintMiB("yen [12]: 64-bit    Footprint: 2097152 B (x)")).toBe(
				2,
			);
			expect(() => footprintMiB("footprint: no process")).toThrow("footprint");
		});

		test("a process of root counts as running", () => {
			expect(alive(1)).toBe(true);
			expect(alive(process.pid)).toBe(true);
			expect(alive(2 ** 30)).toBe(false);
		});
	});

	describe("the runtime runner's launch isolation", () => {
		const template = SHARED_MAC_ENV;
		const extras = { BUD_OUT: "", BUD_KEYS: "40" };

		function withFixture(body: (fixture: Fixture) => void): void {
			const fixture = makeFixture();
			try {
				writeRuntimeConfig(template, fixture.home);
				body(fixture);
			} finally {
				rmSync(fixture.home, { recursive: true, force: true });
			}
		}

		test("both apps read the same config inside the fixture home", () => {
			withFixture((fixture) => {
				const env = fixtureEnvironment(template, fixture.home);
				const stock = join(env.XDG_CONFIG_HOME as string, "ghostty/config");
				for (const path of [env.YEN_CONFIG_PATH as string, stock]) {
					expect(path.startsWith(`${fixture.home}/`)).toBe(true);
					expect(readFileSync(path, "utf8")).toBe(RUNTIME_CONFIG);
				}
			});
		});

		test("a launch carries every listed variable inside the fixture home", () => {
			withFixture((fixture) => {
				const args = runtimeOpenEnv(template, fixture, {
					...extras,
					BUD_OUT: fixture.out,
				});
				const env = new Map(
					args
						.filter((a) => a !== "--env")
						.map((a) => [
							a.slice(0, a.indexOf("=")),
							a.slice(a.indexOf("=") + 1),
						]),
				);
				expect(Object.keys(template).length).toBeGreaterThan(0);
				for (const name of Object.keys(template)) {
					const value = env.get(name) as string;
					expect(
						value === fixture.home || value.startsWith(`${fixture.home}/`),
					).toBe(true);
				}
				expect(env.get("BUD_KEYS")).toBe("40");
			});
		});

		test("a home outside the fixture folder is refused", () => {
			withFixture((fixture) => {
				expect(() =>
					runtimeOpenEnv(template, { ...fixture, home: "/Users/dev" }, extras),
				).toThrow("is not a fixture home");
			});
		});

		test("one variable overridden to a path outside is refused", () => {
			withFixture((fixture) => {
				expect(() =>
					runtimeOpenEnv(template, fixture, {
						...extras,
						XDG_CACHE_HOME: "/Users/dev/Library/Caches",
					}),
				).toThrow("XDG_CACHE_HOME points outside the fixture home");
			});
		});

		test("a missing config, or one that leaves the update check on, is refused", () => {
			withFixture((fixture) => {
				const config = fixtureEnvironment(template, fixture.home)
					.YEN_CONFIG_PATH as string;
				writeFileSync(config, "window-save-state = never\n");
				expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
					"auto-update = off",
				);
				rmSync(config);
				expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
					"YEN_CONFIG_PATH names no file",
				);
			});
		});
	});

	describe("the disk watchdog of a long build", () => {
		test("stops a step below the floor and passes the status of one above it", () => {
			const env: NodeJS.ProcessEnv = {
				NODE_ENV: "test",
				PATH: "/usr/bin:/bin",
			};
			const watch = (floorKb: number, ...cmd: string[]) =>
				spawnSync(
					"/bin/bash",
					["-c", DISK_WATCHDOG, "watchdog", String(floorKb), ...cmd],
					{ env, encoding: "utf8" },
				);
			const end = join(scratch, "the-step-ran-to-its-end");
			const step = ["/usr/bin/perl", "-e", 'sleep 30; open F, ">", shift', end];
			const stopped = watch(Number.MAX_SAFE_INTEGER, ...step);
			expect(stopped.status).toBe(DISK_FLOOR_EXIT);
			expect(stopped.stderr).toContain("DISK_FLOOR");
			expect(existsSync(end)).toBe(false);
			expect(watch(1, "/bin/sh", "-c", "exit 3").status).toBe(3);
			expect(watch(1, "/usr/bin/true").status).toBe(0);
		}, 60_000);

		// A shell can fork a child just as the signal arrives, and the child misses it.
		test.each([
			["alone", []],
			[
				"around another one",
				["/bin/bash", "-c", DISK_WATCHDOG, "watchdog", "1"],
			],
		])(
			"%s, leaves no process of a stopped step, not one that starts late or ignores the signal",
			(kind, inner) => {
				const pids = join(scratch, `step-pids-${kind}`);
				// Reads a full disk once the step's first child runs.
				const df = join(scratch, "df");
				writeFileSync(
					df,
					`#!/bin/bash\nwhile [ ! -s '${pids}' ]; do /bin/sleep 0.05; done\necho; echo "disk 1 1 0"\n`,
					{ mode: 0o755 },
				);
				const step = join(scratch, "step.sh");
				writeFileSync(
					step,
					`child() {
  /usr/bin/perl -e '$SIG{TERM} = "IGNORE" if $ARGV[1]; open F, ">>", $ARGV[0]; print F "$$\\n"; close F; sleep 40' '${pids}' "$1" >/dev/null 2>&1 &
}
trap 'child ""; while [ $(wc -l < "${pids}") -lt 2 ]; do /bin/sleep 0.05; done; exit' TERM
child ignores
wait
`,
				);
				expect(DISK_WATCHDOG).toContain("/bin/df -k .");
				const stopped = spawnSync(
					"/bin/bash",
					[
						"-c",
						DISK_WATCHDOG.replace("/bin/df", df),
						"watchdog",
						"1",
						...inner,
						"/bin/bash",
						step,
					],
					{ encoding: "utf8" },
				);
				const started = readFileSync(pids, "utf8").trim().split("\n");
				const alive = started.filter(
					(pid) => spawnSync("/bin/ps", ["-p", pid]).status === 0,
				);
				for (const pid of alive) process.kill(Number(pid), "SIGKILL");
				expect(stopped.status).toBe(DISK_FLOOR_EXIT);
				expect(started.length).toBeGreaterThanOrEqual(2);
				expect(alive).toEqual([]);
			},
			60_000,
		);

		test.each([
			["SIGHUP", 129],
			["SIGINT", 130],
			["SIGTERM", 143],
		] as const)("ends its step on %s", async (signal, status) => {
			const file = join(scratch, `step-of-${signal}`);
			const proc = Bun.spawn(
				[
					"/bin/bash",
					"-c",
					DISK_WATCHDOG,
					"watchdog",
					"1",
					"/usr/bin/perl",
					"-e",
					'open F, ">", shift; print F $$; close F; sleep 40',
					file,
				],
				{ stderr: "ignore", stdout: "ignore" },
			);
			while (!existsSync(file) || readFileSync(file, "utf8") === "")
				await Bun.sleep(20);
			const step = readFileSync(file, "utf8");
			proc.kill(signal);
			expect(await proc.exited).toBe(status);
			const alive = spawnSync("/bin/ps", ["-p", step]).status === 0;
			if (alive) process.kill(Number(step), "SIGKILL");
			expect(alive).toBe(false);
		});
	});

	describe("the numbers of 1.313", () => {
		test("the record holds sizes and runtime rows, each with its run count and a median inside its range", () => {
			const path = join(root, "rebuild/measurements/1.313.json");
			expect(existsSync(path)).toBe(true);
			const record = JSON.parse(readFileSync(path, "utf8")) as {
				release: { dmg_sha256: string; version: string };
				metrics: Record<
					string,
					{
						median: number;
						range: [number, number];
						runs: number;
						unit: string;
					}
				>;
			};
			const reference = JSON.parse(
				readFileSync(join(root, "rebuild/reference.json"), "utf8"),
			) as { release: { sha256: string } };
			expect(record.release.version).toBe("1.313");
			expect(record.release.dmg_sha256).toBe(reference.release.sha256);
			for (const key of [
				"size-app",
				"size-dmg",
				"launch-first-window",
				"memory-after-workload",
				"idle-cpu",
			])
				expect(Object.keys(record.metrics)).toContain(key);
			for (const [key, m] of Object.entries(record.metrics)) {
				expect(m.runs, key).toBeGreaterThan(0);
				expect(m.unit.length, key).toBeGreaterThan(0);
				expect(m.median, key).toBeGreaterThanOrEqual(m.range[0]);
				expect(m.median, key).toBeLessThanOrEqual(m.range[1]);
			}
		});
	});
});

// The shell startup runner times a real first prompt, with the app's shell
// integration and without it. It must see a slow integration script, and give
// no number when the integration did not load or the shell showed no prompt.
describe("the shell startup runner", () => {
	const scratch = mkdtempSync(join(tmpdir(), "yen-595-shell-"));
	afterAll(() => rmSync(scratch, { recursive: true, force: true }));

	/** An app whose integration runs `body` in each shell, as the engine's loader would. */
	function app(name: string, body: string): string {
		const root = join(scratch, `${name}.app`);
		const scripts = join(root, "Contents/Resources/yen/shell-integration");
		for (const shell of ["zsh", "bash"])
			mkdirSync(join(scripts, shell), { recursive: true });
		writeFileSync(
			join(scripts, "zsh/.zshenv"),
			`export ZDOTDIR="$YEN_ZSH_ZDOTDIR"\n${body}\n`,
		);
		writeFileSync(join(scripts, "bash/yen.bash"), `${body}\n`);
		return root;
	}

	const LOADED = "_yen_bundled() { :; }";
	const work = () => mkdtempSync(join(scratch, "work-"));

	describe("the time to a shell's first prompt", () => {
		for (const shell of ["zsh", "bash"] as const) {
			test(`${shell} waits for the integration, and a plain one does not run it`, async () => {
				const marker = join(scratch, `ran-${shell}`);
				const slow = integrationOf(
					app(`slow-${shell}`, `${LOADED}\n: > ${marker}\n/bin/sleep 0.4`),
				);
				const dir = work();
				const plain = await timeShell(dir, shell, null);
				expect(plain.ms).toBeGreaterThan(0);
				expect(existsSync(marker)).toBe(false);
				const added = await timeShell(dir, shell, slow);
				expect(existsSync(marker)).toBe(true);
				expect(added.ms).toBeGreaterThanOrEqual(400);
				expect(added.cores).toBeGreaterThan(0);
				expect(readdirSync(dir)).toEqual([]);
			}, 30_000);

			test(`${shell} gives no number when the integration did not load`, async () => {
				const silent = integrationOf(app(`silent-${shell}`, ":"));
				await expect(timeShell(work(), shell, silent)).rejects.toThrow(
					"without an integration",
				);
			}, 30_000);

			test(`${shell} gives no number when it shows no prompt`, async () => {
				const broken = integrationOf(app(`broken-${shell}`, "exit 3"));
				await expect(timeShell(work(), shell, broken)).rejects.toThrow(
					"reached no prompt",
				);
			}, 30_000);
		}

		test("an app with no shell integration is refused", () => {
			mkdirSync(join(scratch, "Bare.app/Contents/Resources"), {
				recursive: true,
			});
			expect(() => integrationOf(join(scratch, "Bare.app"))).toThrow(
				"no shell integration",
			);
		});
	});
});

test("reuse requires an existing folder", () => {
	const yen = { process: "yenverify", domain: "d", copy: "verify" } as const;
	const folder = join(scratch, "reuse-arguments");
	const args = ["--reuse-verify", "--verify-dir", folder];
	const check =
		(...argv: string[]) =>
		() =>
			requireSigningWord([yen], argv);
	expect(check("--reuse-verify")).toThrow();
	expect(check(...args)).toThrow();
	mkdirSync(folder);
	expect(check(...args)).not.toThrow();
	expect(check(...args, "--verify-dir", folder)).toThrow();
	const file = join(folder, "file");
	writeFileSync(file, "not a directory");
	expect(check("--reuse-verify", "--verify-dir", file)).toThrow();
	expect(check("--verify-dir", folder)).toThrow();
});

test("reuse and signing are mutually exclusive in either order", () => {
	const yen = { process: "yenverify", domain: "d", copy: "verify" } as const;
	const args = ["--reuse-verify", "--verify-dir", scratch];
	expect(() => requireSigningWord([yen], [...args, "--may-sign"])).toThrow();
	expect(() => requireSigningWord([yen], ["--may-sign", ...args])).toThrow();
});

test("reuse never creates a missing copy or repairs an incomplete one", () => {
	const folder = join(scratch, "reuse-missing");
	const source = join(scratch, "reuse-source.app");
	mkdirSync(source);
	writeFileSync(join(source, "app"), "original");
	const reuse = () => sharedVerifyCopy(folder, source, undefined);
	expect(reuse).toThrow();
	expect(existsSync(folder)).toBe(false);
	mkdirSync(folder);
	expect(reuse).toThrow("incomplete");
	expect(existsSync(join(folder, "signed.json"))).toBe(false);
	expect(existsSync(join(folder, "YENVerify.app"))).toBe(false);
});

test("one signature serves rehearsal, both runners and a restart", () => {
	const folder = join(scratch, "shared");
	const source = join(scratch, "source.app");
	mkdirSync(source);
	writeFileSync(join(source, "app"), "original");
	let made = 0;
	const run = () =>
		sharedVerifyCopy(folder, source, () => {
			made++;
			const app = join(folder, "YENVerify.app");
			mkdirSync(app);
			writeFileSync(join(app, "app"), "signed");
			return app;
		});
	const app = run();
	const reuse = () => sharedVerifyCopy(folder, source, undefined);
	expect(reuse()).toBe(app);
	for (let i = 0; i < 3; i++) expect(run()).toBe(app);
	writeFileSync(join(source, "app"), "new");
	expect(run).toThrow("changed");
	expect(reuse).toThrow("changed");
	writeFileSync(join(source, "app"), "original");
	writeFileSync(join(app, "app"), "other");
	expect(run).toThrow("changed");
	expect(reuse).toThrow("changed");
	expect(made).toBe(1);
});

test("an interrupted signature cannot be repeated automatically", () => {
	const folder = join(scratch, "interrupted");
	let made = 0;
	const run = () =>
		sharedVerifyCopy(folder, scratch, () => {
			made++;
			throw new Error("interrupted");
		});
	expect(run).toThrow("interrupted");
	expect(run).toThrow("incomplete");
	expect(made).toBe(1);
});
