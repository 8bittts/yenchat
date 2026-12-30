// What a number of the pane comparison must mean: both sides did the same work,
// a failed case gives no number, and a pane that is slower on purpose measures
// slower. Nothing here starts a pane.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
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
import { buildSwift, SWIFT_BUILD_LIMIT_MS } from "./fixtures/swift-program";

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
	const cost = { name: "scroll-event", cpuMs: 480, gpuMs: 100, minstr: 6000 };
	const of = (frames: number, events = 500) =>
		caseResult(0, answer({ values: {}, cost, frames, events })).values;
	test("is per event that the pane was given, whatever frames it drew", () => {
		expect(of(500)).toEqual({
			"scroll-event-cpu-ms": 0.96,
			"scroll-event-gpu-ms": 0.2,
			"scroll-event-minstr": 12,
			"scroll-event-frames": 1,
		});
		// The engine also draws refreshes without a change.
		expect(of(720)["scroll-event-cpu-ms"]).toBe(0.96);
		expect(of(720)["scroll-event-minstr"]).toBe(12);
		expect(of(720)["scroll-event-frames"]).toBe(1.44);
	});
	test("also names the time of the graphics processor", () => {
		const values = caseResult(
			0,
			answer({ values: {}, cost: { ...cost, gpuMs: 250 }, events: 500 }),
		).values;
		expect(values["scroll-event-gpu-ms"]).toBe(0.5);
	});
	test("is refused without an event", () => {
		expect(() => of(500, 0)).toThrow("not a number");
	});
	test("all seven costs give a 60 Hz display time for every event", () => {
		for (const [size, changes, scrolls] of [
			[FULL, 1000, 500],
			[SMOKE, 125, 30],
		] as const) {
			const cases = caseArguments("/in", size).filter(
				([name]) => name === "paint" || name === "scroll",
			);
			expect(cases.map(([, what]) => what)).toEqual([
				"one",
				"all",
				"words",
				"mixed",
				"pictures",
				"shader",
				"/in/history",
			]);
			expect(cases.map(([, , count]) => Number(count))).toEqual([
				...Array(6).fill(changes),
				scrolls,
			]);
			const waits = cases.map(([, , , ms]) => Number(ms));
			expect(new Set(waits).size).toBe(1);
			expect(waits[0]).toBeGreaterThan(1000 / 60);
		}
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
		"update-one-gpu-ms": 0.1,
		"update-shader-gpu-ms": 0.4,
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
	test("fail when a shader costs the graphics processor nothing, so it did not run", () => {
		const plain = { ...good, "update-shader-gpu-ms": 0.1 };
		expect(failedControls([run(1, good), run(2, plain)])).toEqual([
			"update-shader-gpu-ms 0.25 is not above update-one-gpu-ms 0.1",
		]);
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
			"scroll-event-gpu-ms": 1,
			"scroll-event-minstr": 4,
			"small-write-kinstr": 9,
		}),
	]);
	expect(Object.keys(limiters).sort()).toEqual([
		"idle-wakeups-per-s-1-hidden",
		"memory-empty-pane-mib",
		"screen-clock-per-s",
		"scroll-event-gpu-ms",
		"scroll-event-minstr",
		"small-write-kinstr",
	]);
});

test("a full run prints 1 GiB, opens and closes 100 panes and idles with 1 and 20", () => {
	const cases = caseArguments("/in", FULL).map((args) => args.join(" "));
	expect(FULL.fileMiB * FULL.bigRepeat).toBe(1024);
	expect(cases).toContain("output output-1gib-mib-per-s /in/plain 32");
	expect(cases).toContain("memory /in/history 100 5 30");
	for (const idle of ["1 visible", "1 hidden", "20 visible", "20 hidden"])
		expect(cases).toContain(`idle ${idle} 12`);
	expect(caseArguments("/in", SMOKE)).toHaveLength(cases.length);
});

test("a full run times a shader, the last write of a print and many small writes", () => {
	const cases = caseArguments("/in", FULL).map((args) => args.join(" "));
	expect(cases).toContain("paint shader 1000 20");
	expect(cases).toContain("last /in/plain 20");
	expect(cases).toContain("small 40000");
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

test.skipIf(process.platform !== "darwin")(
	"only the first completed frame with a stable answer counts",
	() => {
		const source = join(
			import.meta.dir,
			"../scripts/rebuild/pane-compare/Marker.swift",
		);
		const main = join(dir, "main.swift");
		const binary = join(dir, "marker");
		writeFileSync(
			main,
			`
let red: UInt32 = 0xffff0000, green: UInt32 = 0xff00ff00
func time(_ colors: [UInt32?]) -> UInt64? {
    let frames = colors.enumerated().map { FinishedFrame(time: UInt64($0.offset), corner: $0.element) }
    return answer(frames, after: 1, before: 5, red: true)?.time
}
print(time([red, red, green, red, red, green]) ?? 0)
print(time([red, green, red, red, red]) ?? 0)
print(time([green, green, nil, nil]) ?? 0)
print(time([red, red, green, green, green, red]) ?? 0)
print(time([red, red, red, green]) ?? 0)
`,
		);
		const compiled = spawnSync("swiftc", [source, main, "-o", binary], {
			encoding: "utf8",
		});
		expect(compiled.status, compiled.stderr).toBe(0);
		const ran = spawnSync(binary, [], { encoding: "utf8" });
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout.trim().split("\n")).toEqual(["3", "2", "0", "0", "0"]);
	},
	60000,
);

test.skipIf(process.platform !== "darwin")(
	"the paint program leaves enough time for a 60 Hz display to meet the frame threshold",
	() => {
		const binary = buildSwift(
			dir,
			["scripts/rebuild/pane-compare/Program.swift"],
			{
				"main.swift": `
import Darwin
func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) }
try program(Array(CommandLine.arguments.dropFirst()))
`,
			},
		);
		const events = 125;
		const paint = caseArguments(dir, SMOKE).find(
			([name, what]) => name === "paint" && what === "one",
		);
		if (!paint) throw new Error("no paint case");
		const path = join(dir, `report-${events}`);
		const result = spawnSync(binary, ["paint", path, ...paint.slice(1)], {
			encoding: "utf8",
			input: "g",
			timeout: 10000,
		});
		expect(result.status, result.stderr).toBe(0);
		const report = JSON.parse(readFileSync(path, "utf8"));
		expect(report.updates).toBe(events);
		expect(result.stdout.split("\x1b[?2026l")).toHaveLength(events + 1);
		const ticks = Math.floor(((report.end - report.start) * 60) / 1e9);
		const values = { "update-one-frames": Math.min(ticks, events) / events };
		expect(skippedFrames([run(1, values)])).toEqual([]);
	},
	SWIFT_BUILD_LIMIT_MS,
);
