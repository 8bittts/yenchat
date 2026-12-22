// What a number of the runtime runner must mean: the print is timed until the
// terminal has read it, a failed or missing step gives no number, 10 panes
// stay usable, an unfocused window or other work on the Mac is refused, and a
// comparison never names a winner while the ranges overlap.
// Nothing here launches an app: the pane shells run in a pty of this test.

import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appSizes } from "../scripts/rebuild/80-app-size";
import { openArguments } from "../scripts/rebuild/83-app-runtime";
import {
	compare,
	cpuLimiter,
	type MeasuredRun,
	notAMeasurement,
	rotation,
	runFile,
	type Subject,
} from "../scripts/rebuild/lib/measure";
import { SPLITS } from "../scripts/rebuild/lib/run-guard-script";
import {
	BASHRC,
	focusProblem,
	keyLatencies,
	paneConfig,
	scrollRate,
	stampMs,
	variantsFor,
	ZSHRC,
} from "../scripts/rebuild/lib/runtime-workload";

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
			cols: 120,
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
		slow.proc.kill();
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
		missing.proc.kill();
		const file = join(scratch, "short.txt");
		writeFileSync(file, "x\n");
		const silent = pane(file, { answers: false });
		await appears(join(silent.out, "prompt"));
		writeFileSync(join(silent.out, "go-scroll"), "");
		await appears(join(silent.out, "done"));
		silent.proc.kill();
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
		first.proc.kill();
		later.proc.kill();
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
		proc.kill();
		await proc.exited;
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

describe("the launches of one run", () => {
	test("YEN prints with sessions on and off in each pane style, and stock Ghostty once", () => {
		const yen = variantsFor("verify");
		expect(
			yen
				.filter((v) => v.shell === "zsh")
				.map((v) => `${v.sessions ? "on" : "off"} ${v.pane}`)
				.sort(),
		).toEqual([
			"off comfortable",
			"off compact",
			"on comfortable",
			"on compact",
		]);
		// The whole workload runs as the release ships: sessions on, Comfortable.
		expect(yen.filter((v) => v.full)).toEqual([
			expect.objectContaining({ sessions: true, pane: "comfortable" }),
		]);
		expect(variantsFor("as-is").filter((v) => v.shell === "zsh")).toHaveLength(
			1,
		);
		for (const copy of ["verify", "as-is"] as const)
			expect(variantsFor(copy).filter((v) => v.shell === "bash")).toHaveLength(
				1,
			);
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
			const at = Number(/terminal (\d+)/.exec(split)?.[1]) - 1;
			const half = (areas[at] as number) / 2;
			expect(half).toBeGreaterThan(0);
			areas.splice(at, 1, half, half);
		}
		expect(areas).toHaveLength(10);
		expect(Math.min(...areas)).toBeGreaterThanOrEqual(1 / 16);
	});
});

describe("the window stays in front", () => {
	const front = "front=1\n".repeat(20);
	test("only an unbroken watch passes", () => {
		expect(focusProblem(front, 10)).toBe("");
		expect(focusProblem(`${front}front=0\n${front}`, 10)).toContain("1 of 41");
		expect(focusProblem("", 10)).toContain("0 samples");
		expect(focusProblem("front=1\nfront=1\n", 10)).toContain("2 samples");
	});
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
