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
	controlOf,
	keyConfig,
	keyValuesOf,
	order,
	type ScreenReceipt,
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

test("the number of a run is the mean of its answers in milliseconds", () => {
	expect(keyValuesOf(receipt(1, 0, 8))).toEqual({
		"key-to-screen-ms": 12.5,
		"key-to-screen-p90-ms": 17,
	});
	expect(() => keyValuesOf({ ...receipt(1, 0, 8), samples: [] })).toThrow(
		"no answer",
	);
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
