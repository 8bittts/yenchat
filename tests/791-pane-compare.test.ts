// What a number of the pane comparison must mean: both sides did the same work,
// a failed case gives no number, and a pane that is slower on purpose measures
// slower. Nothing here starts a pane.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MeasuredRun } from "../scripts/rebuild/lib/measure";
import {
	caseArguments,
	caseResult,
	FULL,
	failedControls,
	higherIsBetter,
	INPUTS,
	paneLimiters,
	SMOKE,
	sameWork,
	skippedFrames,
	writeInput,
} from "../scripts/rebuild/lib/pane-cases";

const dir = mkdtempSync(join(tmpdir(), "pane-compare-"));
afterAll(() => rmSync(dir, { recursive: true }));

const run = (index: number, values: Record<string, number>): MeasuredRun => ({
	index,
	reported: index > 0,
	load_before: [1, 1, 1],
	load_after: [1, 1, 1],
	busy_cores: [0],
	cores: {},
	values,
	receipt: "",
});
const answer = (change: object = {}) =>
	`noise\nRESULT ${JSON.stringify({ values: { a: 1 }, cores: {}, grid: "124x37", frames: 3, programs: 0, ...change })}\n`;

describe("a case's answer", () => {
	test("is read from the one result line", () => {
		expect(caseResult(0, answer()).values).toEqual({ a: 1 });
	});
	test("is refused after a failure, and the reason is kept", () => {
		expect(() =>
			caseResult(1, "pane-host: key: a key without a frame\n"),
		).toThrow("a key without a frame");
		expect(() => caseResult(1, answer())).toThrow("ended with 1");
		expect(() => caseResult(null, answer())).toThrow("ended with null");
	});
	test("is refused when it is missing, double, empty or without a grid", () => {
		expect(() => caseResult(0, "")).toThrow("0 results");
		expect(() => caseResult(0, answer() + answer())).toThrow("2 results");
		expect(() => caseResult(0, answer({ values: {} }))).toThrow("no value");
		expect(() => caseResult(0, answer({ values: { a: null } }))).toThrow(
			"not a number",
		);
		expect(() => caseResult(0, answer({ grid: "" }))).toThrow("no grid");
	});
});

test("two sides with another grid or another history are not compared", () => {
	const side = { grid: "124x37", history: 46676, events: 500 };
	expect(() => sameWork("scroll", side, { ...side })).not.toThrow();
	expect(() => sameWork("scroll", side, { ...side, grid: "125x37" })).toThrow(
		"125x37",
	);
	expect(() => sameWork("scroll", side, { ...side, history: 4 })).toThrow("4");
	expect(() => sameWork("scroll", side, { ...side, events: 499 })).toThrow(
		"499",
	);
});

describe("a cost", () => {
	const cost = { name: "scroll-event", cpuMs: 480, minstr: 6000 };
	const of = (frames: number, events = 500) =>
		caseResult(0, answer({ values: {}, cost, frames, events })).values;
	test("is per event that the pane was given, whatever frames it drew", () => {
		expect(of(500)).toEqual({
			"scroll-event-cpu-ms": 0.96,
			"scroll-event-minstr": 12,
			"scroll-event-frames": 1,
		});
		// The engine also draws refreshes without a change.
		expect(of(720)["scroll-event-cpu-ms"]).toBe(0.96);
		expect(of(720)["scroll-event-minstr"]).toBe(12);
		expect(of(720)["scroll-event-frames"]).toBe(1.44);
	});
	test("is refused without an event", () => {
		expect(() => of(500, 0)).toThrow("not a number");
	});
	test("is asked for by both a scroll and a paint case", () => {
		const cases = caseArguments("/in", FULL).map((args) => args.join(" "));
		expect(cases).toContain("scroll /in/history 500");
		expect(cases).toContain("paint mixed 8");
		// Rows of one repeated character hit every shortcut of a layout.
		expect(cases).toContain("paint words 8");
	});
});

describe("a side that skips frames", () => {
	const frames = (...all: number[]) =>
		all.map((n, i) =>
			run(i, { "update-one-frames": n, "update-one-minstr": 1 }),
		);
	test("is named, because it looks cheaper for that reason alone", () => {
		expect(skippedFrames(frames(1, 0.98, 0.52, 1))).toEqual([
			"update-one-frames 0.52 is below one frame for each event",
		]);
	});
	test("is not a side that draws more than it was asked, or a first round", () => {
		expect(skippedFrames(frames(0.1, 1, 1.44, 0.97))).toEqual([]);
	});
	test("cannot hide behind an absent count", () => {
		expect(() => skippedFrames([run(1, { "update-one-minstr": 1 })])).toThrow(
			"no frame count",
		);
	});
});

describe("the controls", () => {
	const good = {
		"key-to-frame-ms": 2,
		"key-to-frame-delayed-ms": 19,
		"update-one-minstr": 1,
		"update-all-minstr": 3,
	};
	test("hold when every slower run is above every faster one", () => {
		expect(failedControls([run(0, {}), run(1, good), run(2, good)])).toEqual(
			[],
		);
	});
	test("fail when one run overlaps, a value is missing or nothing ran", () => {
		const late = { ...good, "key-to-frame-ms": 20 };
		expect(failedControls([run(1, good), run(2, late)])).toHaveLength(1);
		const early = { ...good, "key-to-frame-delayed-ms": 1 };
		expect(failedControls([run(1, good), run(2, early)])).toHaveLength(1);
		const { "update-all-minstr": _, ...missing } = good;
		expect(failedControls([run(1, missing)])).toHaveLength(1);
		expect(() => failedControls([run(0, good)])).toThrow("no reported run");
	});
});

test("only throughput and frame rate are better when higher", () => {
	const higher = ["output-plain-mib-per-s", "screen-clock-per-s"];
	const lower = [
		"idle-cpu-ms-per-s-1-hidden",
		"idle-wakeups-per-s-20-visible",
		"key-to-frame-ms",
		"memory-full-pane-mib",
		"scroll-event-minstr",
	];
	expect(higher.filter(higherIsBetter)).toEqual(higher);
	expect(lower.filter(higherIsBetter)).toEqual([]);
});

test("counters, footprints and the clock name why they have no limiter", () => {
	const limiters = paneLimiters([
		run(1, {
			"idle-wakeups-per-s-1-hidden": 1,
			"memory-empty-pane-mib": 2,
			"screen-clock-per-s": 120,
			"scroll-event-minstr": 4,
		}),
	]);
	expect(Object.keys(limiters).sort()).toEqual([
		"idle-wakeups-per-s-1-hidden",
		"memory-empty-pane-mib",
		"screen-clock-per-s",
		"scroll-event-minstr",
	]);
});

test("a full run prints 1 GiB, opens and closes 100 panes and idles with 1 and 20", () => {
	const cases = caseArguments("/in", FULL).map((args) => args.join(" "));
	expect(FULL.fileMiB * FULL.bigRepeat).toBe(1024);
	expect(cases).toContain("output output-1gib-mib-per-s /in/plain 32");
	expect(cases).toContain("memory /in/history 100 5");
	for (const idle of ["1 visible", "1 hidden", "20 visible", "20 hidden"])
		expect(cases).toContain(`idle ${idle} 12`);
	expect(caseArguments("/in", SMOKE)).toHaveLength(cases.length);
});

describe("an input file", () => {
	test("is the same each time and holds whole lines", () => {
		const read = (name: string, input: string) => {
			const path = join(dir, name);
			writeInput(path, INPUTS[input] as (i: number) => string, {
				bytes: 100_000,
			});
			return readFileSync(path, "utf8");
		};
		for (const name of Object.keys(INPUTS)) {
			const text = read(`${name}-1`, name);
			expect(text).toBe(read(`${name}-2`, name));
			expect(text.endsWith("\r\n")).toBe(true);
			expect(Buffer.byteLength(text)).toBeGreaterThanOrEqual(100_000);
		}
	});
	test("shows what its name says", () => {
		const line = (name: string) => INPUTS[name]?.(1) ?? "";
		expect(line("plain")).toMatch(/^[a-z ]+\r\n$/);
		expect(line("color")).toContain("\x1b[38;5;");
		expect(line("unicode")).toMatch(/\p{Script=Han}/u);
		expect(line("long").length).toBeGreaterThan(50_000);
		expect(line("history")).toStartWith("2 ");
	});
	test("can hold an exact count of numbered lines", () => {
		const path = join(dir, "lines");
		writeInput(path, INPUTS.history as (i: number) => string, { lines: 5000 });
		expect(readFileSync(path, "utf8").split("\r\n")).toHaveLength(5001);
		expect(statSync(path).size).toBeGreaterThan(0);
	});
});
