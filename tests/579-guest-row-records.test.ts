import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	judgeRow,
	ROW_RUNS,
	type RowRecord,
	readRowFacts,
	readRowRecords,
	rowEnds,
	rowFindings,
	rowSteps,
	rowWait,
	type Steps,
} from "../scripts/rebuild/lib/guest-rows";
import { WINDOW } from "../scripts/rebuild/lib/guest-rows-display";

// A record of a guest run ends a row's wait only while it is of the image that
// ships and of the files in this tree. A record of older files says nothing
// about what a user gets.

const root = join(import.meta.dir, "..");
const facts = readRowFacts(root);
const SHA = "a".repeat(64);

const steps: Steps = {
	"rr-desktop": {
		desktop: "clear",
		screens: "1",
		scale: "1",
		points: "1920x1200",
	},
	"rr-image": { gatekeeper: "accepted" },
	"rr-open-first": { windows_before: "", windows: "600x660" },
	"rr-eject": { windows: "" },
	"rr-open-again": { windows_before: "", windows: "600x660" },
};
const record: RowRecord = {
	run: "rr-display",
	image_sha256: facts.image_sha256,
	sources: facts.sources.display,
	steps,
	pictures: { "first.png": SHA, "again.png": SHA },
	deleted: true,
};
const failing = (step: string, change: Record<string, string>) =>
	judgeRow({
		...record,
		steps: { ...steps, [step]: { ...steps[step], ...change } },
	})
		.filter((f) => !f.holds)
		.map((f) => f.fact);

describe("the image on a 1x display", () => {
	test("stands with the documented window, twice", () => {
		expect(WINDOW).toBe("600x660");
		expect(rowFindings(record, facts)).toEqual([]);
	});

	test.each<[string, string, Record<string, string>, string]>([
		["a Retina display", "rr-desktop", { scale: "2" }, "display-is-1x"],
		["an unread scale", "rr-desktop", { scale: "" }, "display-is-1x"],
		[
			"another window size",
			"rr-open-first",
			{ windows: "920x436" },
			"image-opens-one-window",
		],
		[
			"2 windows",
			"rr-open-first",
			{ windows: "600x660,600x660" },
			"image-opens-one-window",
		],
		[
			"a window that was open before",
			"rr-open-first",
			{ windows_before: "600x660" },
			"image-opens-one-window",
		],
		[
			"another layout the second time",
			"rr-open-again",
			{ windows: "600x700" },
			"second-opening-is-the-same",
		],
		[
			"a window that never closed",
			"rr-eject",
			{ windows: "600x660" },
			"second-opening-is-the-same",
		],
		[
			"a covered desktop",
			"rr-desktop",
			{ desktop: "covered" },
			"pictures-kept",
		],
		[
			"an image that Gatekeeper refuses",
			"rr-image",
			{ gatekeeper: "rejected" },
			"gatekeeper-accepts-the-image",
		],
	])("refuses %s", (_, step, change, fact) => {
		expect(failing(step, change)).toEqual([fact]);
	});

	test("refuses a run without its 2 pictures", () => {
		const one = { ...record, pictures: { "first.png": SHA } };
		expect(judgeRow(one).filter((f) => !f.holds)).toHaveLength(1);
	});
});

describe("a record", () => {
	test("ends its own wait only", () => {
		expect(rowEnds([record], facts)).toEqual({
			[rowWait("rr-display")]: {
				file: "rebuild/guest/rows/rr-display.json",
				by: "128 --run rr-display",
			},
		});
	});

	test.each<[string, Partial<RowRecord>]>([
		["of another image", { image_sha256: SHA }],
		["whose clone is still there", { deleted: false }],
		["of files that changed", { sources: { "scripts/lib/host-app.sh": SHA } }],
		["of no known run", { run: "rr-nothing" }],
		["with no steps", { steps: {} }],
	])("%s ends nothing", (_, change) => {
		const other = { ...record, ...change };
		expect(rowFindings(other, facts).length).toBeGreaterThan(0);
		expect(rowEnds([other], facts)).toEqual({});
	});

	test("of a control that broke nothing is a finding", () => {
		const control: RowRecord = {
			...record,
			run: "rr-keychain-control",
			image_sha256: "",
			sources: facts.sources.keychain,
		};
		const found = rowFindings(control, facts);
		expect(found.some((f) => f.includes("nothing-before fails"))).toBe(true);
		expect(rowEnds([control], facts)).toEqual({});
	});

	test("that is committed stands", () => {
		for (const r of readRowRecords(root))
			expect(rowFindings(r, facts), r.run).toEqual([]);
	});
});

describe("the runs", () => {
	test("have a control for each part that deletes, and scripts that are valid shell", () => {
		const controls = Object.values(ROW_RUNS).filter((r) => r.breaks.length > 0);
		expect(controls.map((r) => r.part).sort()).toEqual(["keychain", "repair"]);
		for (const run of Object.keys(ROW_RUNS))
			for (const { name, script } of rowSteps(run, [SHA, SHA])) {
				const r = spawnSync("/bin/sh", ["-n"], { input: script });
				expect(r.status, name).toBe(0);
				expect(script).toContain(`marker=${name}`);
			}
	});

	test("change a display only on a virtual machine", () => {
		// Read, not run: were the check gone, a run would change this Mac's display.
		const tool = readFileSync(
			join(root, "scripts/rebuild/lib/display-mode.swift"),
			"utf8",
		);
		const guard = tool.indexOf("\nrequireGuest()\n");
		expect(guard).toBeGreaterThan(0);
		expect(tool.slice(0, guard)).not.toMatch(/\bCG[A-Z]\w+\(/);
	});

	test("answer no prompt and change no permission", () => {
		for (const run of Object.keys(ROW_RUNS))
			for (const { name, script } of rowSteps(run, [SHA, SHA]))
				expect(script, name).not.toMatch(
					/tccutil|TCC\.db|sudo|tell application|authorizationdb|add-trusted-cert/,
				);
	});
});
