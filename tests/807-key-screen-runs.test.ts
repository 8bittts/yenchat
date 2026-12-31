// The key-to-screen runs of the three panes: the order that both comparisons
// need, trial IDs that no session uses twice, and a record the judge of the
// delay control accepts. Nothing here opens a window or posts a key.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	accessProblems,
	confirmObserver,
	controlOf,
	keyConfig,
	keyTrials,
	keyValuesOf,
	order,
	type ScreenReceipt,
	settleKeys,
	targetScript,
	trialIds,
} from "../scripts/rebuild/lib/key-screen-runs";
import { buildSwift, SWIFT_BUILD_LIMIT_MS } from "./fixtures/swift-program";

const dir = mkdtempSync(join(tmpdir(), "key-screen-"));
afterAll(() => rmSync(dir, { recursive: true }));

const receipt = (trialID: number, delay: number, ms: number): ScreenReceipt => {
	const start = trialID * 1e9;
	return {
		trialID,
		delayMicroseconds: delay,
		numer: 125,
		denom: 3,
		samples: Array.from({ length: 150 }, (_, i) => {
			const posted = start + i * 4_800_000;
			return {
				index: i + 1,
				posted,
				displayed: posted + (ms + (i % 10)) * 24_000,
			};
		}),
	};
};

describe("the order of the runs", () => {
	const runs = order(5, 3);
	test("gives each side one run a round, and each a different place in turn", () => {
		expect(runs).toHaveLength(20);
		for (let round = 0; round < 5; round++) {
			const sides = runs
				.filter((r) => r.round === round && !r.delayed)
				.map((r) => r.side);
			expect([...sides].sort()).toEqual([0, 1, 2]);
		}
		const first = [0, 4, 8].map((at) => runs[at]?.side);
		expect(first).toEqual([0, 1, 2]);
	});
	test("alternates the first side without and with the delay, which its judge requires", () => {
		const own = runs.filter((r) => r.side === 0).map((r) => r.delayed);
		expect(own).toEqual(Array.from({ length: 10 }, (_, i) => i % 2 === 1));
		expect(runs.filter((r) => r.delayed && r.side !== 0)).toEqual([]);
	});
});

test("the four first launches finish before any keyboard sample counts", () => {
	const runs = keyTrials(5, 3, false);
	const reported = runs.filter((run) => run.reported);
	expect(reported).toHaveLength(20);
	expect(
		reported.map(({ round, side, delayed }) => ({ round, side, delayed })),
	).toEqual(order(5, 3));
	expect(reported.every((run) => run.keys === 150)).toBe(true);
	expect(runs).toHaveLength(24);
	expect(
		runs
			.slice(0, 4)
			.map(({ side, delayed, keys, reported }) => [
				side,
				delayed,
				keys,
				reported,
			]),
	).toEqual([
		[0, false, 10, false],
		[0, true, 10, false],
		[1, false, 10, false],
		[2, false, 10, false],
	]);
});

test("smoke still takes only ten answers per side and delay control", () => {
	const runs = keyTrials(1, 3, true);
	expect(runs).toHaveLength(4);
	expect(runs.every((run) => run.reported && run.keys === 10)).toBe(true);
});

test("key warmup needs consecutive quiet intervals within a bounded wait", async () => {
	const samples = [0.6, 0.8, 1, 0.7, 0.7, 1.65];
	expect(await settleKeys(2, async () => samples.shift() ?? 0.9)).toBe(12);
	await expect(settleKeys(0.8, async () => 0.9)).rejects.toThrow(
		"did not stay",
	);
	await expect(settleKeys(2, async () => NaN)).rejects.toThrow(
		"invalid background load",
	);
	await expect(
		settleKeys(2, async () => {
			throw new Error("interrupted");
		}),
	).rejects.toThrow("interrupted");
});

describe("trial IDs", () => {
	test("are never given twice, also to a later session, and all have equal markers", () => {
		const ledger = join(dir, "ledger");
		const all = [...trialIds(ledger, 20), ...trialIds(ledger, 20)];
		expect(new Set(all).size).toBe(40);
		for (const id of all) {
			expect(id).toBeGreaterThan(0);
			expect(id).toBeLessThan(2 ** 24);
			expect(id.toString(2).replaceAll("0", "")).toHaveLength(12);
		}
	});
	test("concurrent sessions never receive the same marker", async () => {
		const file = join(dir, "concurrent");
		const worker = `
            import {trialIds} from "./scripts/rebuild/lib/key-screen-runs";
            const ids=[];
            for(let i=0;i<100;i++) ids.push(...trialIds(process.argv[1],1));
            console.log(JSON.stringify(ids));
        `;
		const jobs = Array.from({ length: 4 }, () =>
			Bun.spawn([process.execPath, "-e", worker, file], {
				stdout: "pipe",
				stderr: "pipe",
			}),
		);
		const results = await Promise.all(
			jobs.map(async (job) => {
				const [status, output, reason] = await Promise.all([
					job.exited,
					new Response(job.stdout).text(),
					new Response(job.stderr).text(),
				]);
				return { status, output, reason };
			}),
		);
		for (const r of results) expect(r.status, r.reason).toBe(0);
		const ids = results.flatMap((r) => JSON.parse(r.output));
		expect(ids).toHaveLength(400);
		expect(new Set(ids).size).toBe(400);
		expect(trialIds(file, 1)).toEqual([(400 << 12) | (4095 - 400)]);
	}, 20000);
	test("end when the numbers are used up, and an unreadable record gives none", () => {
		const ledger = join(dir, "full");
		writeFileSync(ledger, "4090\n");
		expect(() => trialIds(ledger, 20)).toThrow("4096");
		expect(readFileSync(ledger, "utf8")).toBe("4090\n");
		writeFileSync(ledger, "many\n");
		expect(() => trialIds(ledger, 1)).toThrow("record of the trial IDs");
	});
});

test("the pane runs the target, keeps its exit code and stays open for the last frame", () => {
	const script = targetScript("/w/key-latency", "/h/out", 16667, 4095);
	expect(script).toContain("'/w/key-latency' target 16667 4095\n");
	expect(script).toContain("echo $? > '/h/out/target-exit'\n");
	expect(() => targetScript("/w/it's", "/h/out", 0, 1)).toThrow("quote");
	const config = keyConfig("/h/target.sh");
	expect(config).toContain("command = direct:/bin/bash /h/target.sh\n");
	expect(config).toContain("background-opacity = 1\n");
	expect(config).toContain("cursor-style-blink = false\n");
});

const plan = { trial: 1, delay: 0, keys: 150 };
test("only a complete matching observer receipt releases this trial once", () => {
	const out = mkdtempSync(join(dir, "observed-"));
	const valid = receipt(1, 0, 8);
	for (const wrong of [
		receipt(2, 0, 8),
		receipt(1, 8333, 12),
		{ ...valid, samples: valid.samples.slice(1) },
	]) {
		expect(() => confirmObserver(out, wrong, plan)).toThrow();
	}
	confirmObserver(out, valid, plan);
	expect(readFileSync(join(out, "observed-1"), "utf8")).toBe("");
	expect(() => confirmObserver(out, valid, plan)).toThrow();
});
test("each measured pane has the requested markers and both processes succeeded", () => {
	const r = receipt(1, 0, 8);
	for (const bad of [
		{ ...r, trialID: 2 },
		{ ...r, delayMicroseconds: 1 },
		{ ...r, denom: 0 },
		{ ...r, samples: r.samples.slice(1) },
	])
		expect(() => keyValuesOf(bad, plan, "0")).toThrow();
	for (const code of ["", "1", "  ", "interrupted"])
		expect(() => keyValuesOf(r, plan, code)).toThrow();
	const shorter = { ...r, samples: r.samples.slice(0, 10) };
	expect(keyValuesOf(shorter, { ...plan, keys: 10 }, "0\n")).toEqual(
		keyValuesOf(r, plan, "0"),
	);
});
test("every pane rejects an out-of-order or repeated response", () => {
	for (const change of [{ displayed: 1 }, { index: 3 }, { posted: 0 }]) {
		const r = receipt(1, 0, 8);
		const second = r.samples[1];
		if (!second) throw new Error("missing sample");
		Object.assign(second, change);
		expect(() => keyValuesOf(r, plan, "0")).toThrow();
	}
});
test("the number of a run is the mean of its answers in milliseconds", () => {
	expect(keyValuesOf(receipt(1, 0, 8), plan, "0")).toEqual({
		"key-to-screen-ms": 12.5,
		"key-to-screen-p90-ms": 17,
	});
	expect(() =>
		keyValuesOf({ ...receipt(1, 0, 8), samples: [] }, plan, "0"),
	).toThrow("no answer");
});

describe("the delay control", () => {
	const mac = { hz: 60, cores: 18, load: 1 };
	const runs = (shift: number) =>
		Array.from({ length: 10 }, (_, i) => ({
			targetExit: 0,
			observerExit: 0,
			receipt: receipt(i + 1, i % 2 ? 16_667 : 0, 8 + (i % 2) * shift),
		}));
	test("holds when one frame of delay measures slower", () => {
		const held = controlOf(mac, runs(16));
		expect(held).toMatchObject({ held: true });
		expect(held.answer).toMatchObject({ verdict: "slower", runsPerSide: 5 });
	});
	test("does not hold when the ranges meet, and invalid evidence is an error", () => {
		const [first] = runs(16);
		if (!first) throw new Error("no run");
		const late = runs(16).map((run, i) =>
			i === 0 ? { ...run, receipt: receipt(1, 0, 40) } : run,
		);
		expect(controlOf(mac, late).held).toBe(false);
		expect(() => controlOf(mac, [first])).toThrow("five pairs");
	});
});

test("a missing permission is named, and an unknown answer is none", () => {
	expect(accessProblems("screen=true post=true\n")).toEqual([]);
	expect(accessProblems("screen=false post=false\n")).toEqual([
		expect.stringContaining("Screen & System Audio Recording"),
		expect.stringContaining("Accessibility"),
	]);
	expect(() => accessProblems("")).toThrow("permissions");
});

test(
	"the tool answers what is allowed without a question, and refuses to quit no process",
	() => {
		const tool = buildSwift(
			dir,
			[
				"scripts/manual/34-key-marker.swift",
				"scripts/manual/34-measure-key-latency.swift",
			],
			{},
			["-j1", "-O", "-parse-as-library"],
		);
		const ask = (...args: string[]) =>
			spawnSync(tool, args, { encoding: "utf8", timeout: 20_000 });
		expect(ask("access").stdout).toMatch(
			/^screen=(true|false) post=(true|false)\n$/,
		);
		for (const pid of ["0", "-1", "x"]) expect(ask("quit", pid).status).toBe(1);
	},
	SWIFT_BUILD_LIMIT_MS + 30_000,
);

test(
	"the target holds its last frame until its own observer finishes without another key",
	() => {
		const folder = mkdtempSync(join(dir, "finish-"));
		const tool = buildSwift(
			folder,
			[
				"scripts/manual/34-key-marker.swift",
				"scripts/manual/34-measure-key-latency.swift",
			],
			{},
			["-j1", "-O", "-parse-as-library"],
		);
		for (const [mode, keys] of [
			["normal", 1],
			["normal", 255],
			["early", 2],
			["stale", 1],
		] as const) {
			const out = mkdtempSync(join(folder, mode));
			const script = join(out, "target.sh");
			writeFileSync(script, targetScript(tool, out, 0, 42, keys));
			const trial = spawnSync(
				"/usr/bin/python3",
				[
					"-c",
					String.raw`
import os,pty,sys,subprocess,termios,select,struct,fcntl,time
from pathlib import Path
out=Path(sys.argv[1])
mode,n=sys.argv[2],int(sys.argv[3])
done=out/'observed-42'
code=out/'target-exit'
if mode=='stale': done.touch()
master,slave=pty.openpty()
fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",24,80,0,0))
original=termios.tcgetattr(slave)
p=subprocess.Popen(['/bin/bash',str(out/'target.sh')],stdin=slave,stdout=slave,stderr=slave)
def frame():
 data=b''
 while b'\x1b[0m' not in data:
  assert select.select([master],[],[],1)[0],"no frame"
  data+=os.read(master,4096)
 assert data.count(b'\x1b[48;2;')==49
try:
 if mode!='stale':
  frame()
  if mode=='early': os.write(master,b'q')
  else:
   for _ in range(n):
    os.write(master,b'a')
    frame()
   (out/'observed-43').touch()
   assert not select.select([master],[],[],0.1)[0]
   assert not code.exists() and termios.tcgetattr(slave)!=original
   done.touch()
 deadline=time.monotonic()+2
 while not code.exists() or not code.stat().st_size:
  assert time.monotonic()<deadline,"missing target exit after observer completion"
  time.sleep(.01)
 assert int(code.read_text())==(0 if mode=='normal' else 1)
 assert termios.tcgetattr(slave)==original
finally:
 p.kill()
 p.wait(timeout=1)
 os.close(master)
 os.close(slave)
`,
					out,
					mode,
					String(keys),
				],
				{ encoding: "utf8", timeout: 9000 },
			);
			expect(trial.status, trial.stderr).toBe(0);
		}
	},
	SWIFT_BUILD_LIMIT_MS + 30_000,
);
