import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recordFindings } from "../scripts/rebuild/100-offline-matrix";
import {
	type Every,
	type HostLoad,
	hostLoadFindings,
	LOAD_INTERVAL_MS,
	LOAD_LIMIT,
	loadBoundRun,
	OFFLINE_RECORD,
	type OfflineRecord,
} from "../scripts/rebuild/lib/offline-matrix";

// A matrix run on a loaded host fails tests on time limits, so the run
// samples the 1 minute load average from its start to its end and writes no
// record when a sample passes the limit (_docs/16-rebuild.md → Offline rows
// on both builds). The reader and the clock are fakes: no test needs a real load.

const root = join(import.meta.dir, "..");

/** A reader that returns the given loads in order, and a clock whose ticks the test fires. */
function fakeHost(loads: (number | Error)[]) {
	let next = 0;
	const ticks: (() => void)[] = [];
	let stopped = 0;
	const read = (): number => {
		const v = loads[Math.min(next++, loads.length - 1)] as number | Error;
		if (v instanceof Error) throw v;
		return v;
	};
	const every: Every = (ms, fn) => {
		expect(ms).toBe(LOAD_INTERVAL_MS);
		ticks.push(fn);
		return () => {
			stopped++;
		};
	};
	const tick = () => {
		for (const fn of ticks) fn();
	};
	return { every, read, stopped: () => stopped, tick };
}

const record = (): OfflineRecord =>
	JSON.parse(readFileSync(join(root, OFFLINE_RECORD), "utf8")) as OfflineRecord;

const calmLoad = (over: Partial<HostLoad> = {}): HostLoad => ({
	end: 4,
	interval_seconds: LOAD_INTERVAL_MS / 1000,
	limit: LOAD_LIMIT,
	peak: 12,
	samples: 4,
	start: 3,
	...over,
});

describe("a matrix run under the load limit", () => {
	test("the limit is a 1 minute load average of 60", () => {
		expect(LOAD_LIMIT).toBe(60);
	});

	test("records the start, peak and end load and the sample count with the rows", async () => {
		const host = fakeHost([3, 12, 7, 4]);
		const written: unknown[] = [];
		const load = await loadBoundRun({
			every: host.every,
			read: host.read,
			run: async (calm) => {
				host.tick();
				calm();
				host.tick();
				calm();
				return "rows";
			},
			write: (rows, l) => written.push([rows, l]),
		});
		expect(load).toEqual(calmLoad());
		expect(written).toEqual([["rows", calmLoad()]]);
		expect(host.stopped()).toBe(1);
	});

	test("a load equal to the limit still counts as calm", async () => {
		const host = fakeHost([60, 60]);
		let wrote = 0;
		const load = await loadBoundRun({
			every: host.every,
			read: host.read,
			run: async () => "rows",
			write: () => wrote++,
		});
		expect([load.peak, load.samples, wrote]).toEqual([60, 2, 1]);
	});
});

describe("a matrix run that the load voids writes nothing", () => {
	test("a sample above the limit stops the run at the next side and names the peak and the limit", async () => {
		const host = fakeHost([5, 61.5, 9]);
		let wrote = 0;
		let sides = 0;
		const run = loadBoundRun({
			every: host.every,
			read: host.read,
			run: async (calm) => {
				for (let i = 0; i < 3; i++) {
					if (i === 1) host.tick();
					calm();
					sides++;
				}
				return "rows";
			},
			write: () => wrote++,
		});
		await expect(run).rejects.toThrow(
			"VOID|offline-matrix|peak=61.5 limit=60: the host load voids the run; no record written",
		);
		expect([sides, wrote, host.stopped()]).toEqual([1, 0, 1]);
	});

	test("a start above the limit runs no test", async () => {
		const host = fakeHost([75]);
		let ran = 0;
		let wrote = 0;
		await expect(
			loadBoundRun({
				every: host.every,
				read: host.read,
				run: async () => {
					ran++;
					return "rows";
				},
				write: () => wrote++,
			}),
		).rejects.toThrow("VOID|offline-matrix|peak=75 limit=60");
		expect([ran, wrote]).toEqual([0, 0]);
	});

	test("a peak at the end sample still voids the run", async () => {
		const host = fakeHost([5, 80]);
		let wrote = 0;
		await expect(
			loadBoundRun({
				every: host.every,
				read: host.read,
				run: async () => "rows",
				write: () => wrote++,
			}),
		).rejects.toThrow("VOID|offline-matrix|peak=80 limit=60");
		expect(wrote).toBe(0);
	});
});

describe("a load that cannot be read fails closed", () => {
	for (const [name, bad] of [
		["a reader error", new Error("no load")],
		["a value that is not a number", Number.NaN],
		["a negative value", -1],
	] as const)
		test(`on ${name}, mid-run`, async () => {
			const host = fakeHost([4, bad, 4]);
			let wrote = 0;
			await expect(
				loadBoundRun({
					every: host.every,
					read: host.read,
					run: async (calm) => {
						host.tick();
						calm();
						return "rows";
					},
					write: () => wrote++,
				}),
			).rejects.toThrow(
				"FAIL|offline-matrix|the host load cannot be read; no record written",
			);
			expect(wrote).toBe(0);
		});

	test("at the start, before any test runs", async () => {
		const host = fakeHost([new Error("no load")]);
		let ran = 0;
		await expect(
			loadBoundRun({
				every: host.every,
				read: host.read,
				run: async () => {
					ran++;
					return "rows";
				},
				write: () => undefined,
			}),
		).rejects.toThrow("FAIL|offline-matrix|the host load cannot be read");
		expect(ran).toBe(0);
	});
});

describe("the check of a record's host load", () => {
	test("passes a record under the limit", () => {
		expect(hostLoadFindings(calmLoad())).toEqual([]);
	});

	test("refuses a record with no host load", () => {
		const { host_load: _, ...bare } = { ...record(), host_load: calmLoad() };
		expect(hostLoadFindings(undefined)).toEqual([
			"the record states no host load",
		]);
		expect(recordFindings(root, bare as OfflineRecord)).toContain(
			"the record states no host load",
		);
	});

	test("refuses a record whose peak is above the limit", () => {
		expect(hostLoadFindings(calmLoad({ peak: 61 }))).toEqual([
			"the host load reached 61, above the limit of 60",
		]);
		expect(
			recordFindings(root, {
				...record(),
				host_load: calmLoad({ peak: 108 }),
			}),
		).toContain("the host load reached 108, above the limit of 60");
	});

	test("refuses a record that states another limit or an incomplete load", () => {
		expect(hostLoadFindings(calmLoad({ limit: 100 }))).toEqual([
			"the record states a load limit of 100, not 60",
		]);
		for (const bad of [
			calmLoad({ samples: 1 }),
			calmLoad({ start: 13 }),
			calmLoad({ end: Number.NaN }),
			{ ...calmLoad(), peak: undefined },
		])
			expect(hostLoadFindings(bad)).toEqual([
				"the record's host load is not a whole sample set",
			]);
	});
});

describe("the owner doc states the limit", () => {
	test("in the section that owns the offline matrix", () => {
		const doc = readFileSync(join(root, "_docs/16-rebuild.md"), "utf8");
		const start = doc.indexOf("\n## Offline rows\n");
		expect(start).toBeGreaterThan(-1);
		const section = doc.slice(start + 1).split("\n## ")[0];
		expect(section).toContain(
			`1 minute load average above ${LOAD_LIMIT} writes no record`,
		);
	});
});
