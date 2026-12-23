import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compare, latency } from "../scripts/manual/41-settings-latency";

const scratch = mkdtempSync(join(tmpdir(), "yen-730-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const open = {
	title: "Appearance",
	selected: "Appearance",
	enabled: true,
	contrast: 80,
	baseline: 25,
	frames: [
		[4, 25],
		[8, 12],
		[14, 0],
		[20, 0],
	] as [number, number][],
};
function runs() {
	return Array.from({ length: 10 }, (_, i) => ({
		version: i % 2 ? "2.000" : "1.313",
		launch: i + 1,
		pid: 100 + i,
		load: "load averages: 1 2 3",
		cores: 10,
		region: "120,300,220,100",
		open: { ...open, frames: [[10 + i, 0]] as [number, number][] },
		reopen: open,
		switchPane: {
			...open,
			title: "General",
			selected: "General",
			frames: [[i % 2 ? 40 : 60, 0]] as [number, number][],
		},
	}));
}

test("ignore partial draws and transient matches before the usable frame", () => {
	expect(latency(open, "Appearance")).toBe(14);
	expect(
		latency({ ...open, frames: [[1, 0], ...open.frames] }, "Appearance"),
	).toBe(14);
});
test("reject stale, blank, late, unordered and wrong-pane evidence", () => {
	for (const change of [
		{ frames: [] },
		{ frames: [[0, 0]] },
		{ frames: [[2001, 0]] },
		{
			frames: [
				[5, 3],
				[2, 0],
			],
		},
		{ frames: [[5, 10]] },
		{ frames: [[5, NaN]] },
		{ baseline: 0 },
		{ contrast: 0 },
		{ title: "General" },
		{ selected: "General" },
		{ enabled: false },
	]) {
		expect(() =>
			latency({ ...open, ...change } as typeof open, "Appearance"),
		).toThrow();
	}
});
test("separate medians and ranges with noise and limiter caveats", () => {
	const result = compare(runs());
	expect(result.open.before).toEqual({ median: 14, min: 10, max: 18 });
	expect(result.open.signal).toBe("within noise");
	expect(result.reopen.after.median).toBe(14);
	expect(result.switchPane.deltaMs).toBe(-20);
	expect(result.verdict).toBe("inconclusive");
});
test("reject incomplete, reordered, reused or failed runs", () => {
	const rows = runs();
	expect(() => compare(rows.slice(0, 8))).toThrow();
	expect(() => compare(rows.slice(0, 9))).toThrow();
	for (const patch of [
		{ version: "1.313" },
		{ launch: 1 },
		{ cores: 0 },
		{ load: "" },
		{ error: "timeout" },
		{ switchPane: open },
	]) {
		const bad = runs();
		const row = bad[1];
		if (!row) throw Error("Missing fixture");
		Object.assign(row, patch);
		expect(() => compare(bad)).toThrow();
	}
});

test("use the last pre-input crop and display ticks to measure the settled control", () => {
	const fixture = [
		{ ticks: 10, pixels: [0, 100] },
		{ ticks: 50, pixels: [0, 0] },
		{ ticks: 100, pixels: [0, 100] },
		{ ticks: 200, pixels: [0, 50] },
		{ ticks: 300, pixels: [0, 100] },
	];
	const run = Bun.spawnSync(
		[
			"/usr/bin/swift",
			"-DSETTINGS_LATENCY_FIXTURE",
			"-module-cache-path",
			scratch,
			"scripts/manual/41-capture-settings.swift",
		],
		{ stdin: Buffer.from(JSON.stringify(fixture)), timeout: 90000 },
	);
	expect(run.exitCode, run.stderr.toString()).toBe(0);
	const observed = JSON.parse(run.stdout.toString());
	expect(observed.baseline).toBe(50);
	expect(observed.contrast).toBe(100);
	expect(observed.frames).toHaveLength(2);
	expect(observed.frames[0][1]).toBe(25);
	expect(latency(observed, "Appearance")).toBeCloseTo(
		2 * observed.frames[0][0],
		8,
	);
}, 100000);

test("CLI counts all failed attempts and withholds a partial report", () => {
	const attempts = [
		...runs(),
		{ error: "Baseline timeout" },
		{ ...runs()[0], open: { ...open, frames: [[2001, 0]] } },
		{ ...runs()[1], switchPane: open },
	];
	const run = Bun.spawnSync(
		[process.execPath, "scripts/manual/41-settings-latency.ts"],
		{
			stdin: Buffer.from(attempts.map((row) => JSON.stringify(row)).join("\n")),
		},
	);
	expect(run.exitCode).toBe(1);
	expect(run.stdout.toString()).toBe("");
	expect(JSON.parse(run.stderr.toString())).toMatchObject({
		failures: 3,
		timeouts: 2,
		attempts: 13,
	});
});
