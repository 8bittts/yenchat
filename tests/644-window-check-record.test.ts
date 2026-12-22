import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	readWindowFacts,
	readWindowRecord,
	type WindowRecord,
	windowEnds,
	windowFindings,
} from "../scripts/rebuild/lib/window-checks";

// These scripts ran on a screen, and their logs are not committed. The
// record must show which build each one judged and what it printed: a check of
// another build, or one that stopped early, proves nothing about 2.000.

const root = join(import.meta.dir, "..");
const facts = readWindowFacts(root);
const record = readWindowRecord(root) as WindowRecord;
const COPY = "run scripts/manual/18-make-verify-copy.sh";
const LAUNCH = "run scripts/manual/33-check-native-launch-defaults.py";
const MEMORY = "run scripts/manual/27-run-settings-memory-benchmark.sh";
const LAYOUT = "run scripts/manual/14-verify-dmg-layout.sh";

type Part =
	| "verify_copy"
	| "launch_defaults"
	| "settings_memory"
	| "dmg_layout";
const edited = (change: (r: WindowRecord) => void): WindowRecord => {
	const out = structuredClone(record);
	change(out);
	return out;
};
const swap = (part: Part, from: string | RegExp, to: string): WindowRecord =>
	edited((r) => {
		const text = r[part].lines.join("\n");
		if (text.replace(from, to) === text) throw new Error(`no ${from}`);
		r[part].lines = text.replace(from, to).split("\n");
	});
const ended = (r: WindowRecord | null) => Object.keys(windowEnds(r, facts));

describe("the committed record", () => {
	test("stands and ends the wait of each script", () => {
		expect(windowFindings(record, facts)).toEqual([]);
		expect(ended(record).sort()).toEqual([LAYOUT, COPY, MEMORY, LAUNCH].sort());
	});

	test("claims no exit code, and calls its memory numbers no measure of speed", () => {
		expect(JSON.stringify(record)).not.toContain('"exit"');
		expect(record.settings_memory.purpose).toContain("not a performance");
	});

	test("ends nothing when it is missing or of another commit", () => {
		expect(ended(null)).toEqual([]);
		expect(windowFindings(null, facts)).toHaveLength(1);
		expect(ended({ ...record, commit: "a".repeat(40) })).toEqual([]);
	});
});

describe("the verify copy is the candidate with another name and signature", () => {
	const EXTRA = "Contents/Resources/yen/themes/Dracula";
	test.each<[string, (r: WindowRecord) => void]>([
		[
			"made from another app",
			(r) => {
				r.verify_copy.source_manifest_sha256 = "b".repeat(64);
			},
		],
		["with another file changed", (r) => r.verify_copy.differ.push(EXTRA)],
		["with a file missing", (r) => r.verify_copy.missing.push(EXTRA)],
		["with a file added", (r) => r.verify_copy.added.push(EXTRA)],
		[
			"with other code",
			(r) => {
				r.verify_copy.unsigned["Contents/MacOS/yenverify"] = "c".repeat(64);
			},
		],
		[
			"with a tool that nobody compared",
			(r) => {
				delete r.verify_copy.unsigned["Contents/Resources/bin/zmx"];
			},
		],
		[
			"with another Info.plist key changed",
			(r) => r.verify_copy.plist_keys.push("SUFeedURL"),
		],
		[
			"that codesign did not accept",
			(r) => {
				r.verify_copy.lines = [];
			},
		],
	])("not a copy %s, and then its launch proves nothing", (_, change) => {
		expect(ended(edited(change)).sort()).toEqual([LAYOUT, MEMORY].sort());
	});

	test("one launch order is not both", () => {
		const twice = edited((r) => {
			const [first = ""] = r.launch_defaults.lines;
			r.launch_defaults.lines = [first, first];
		});
		expect(ended(twice)).not.toContain(LAUNCH);
		expect(ended(twice)).toContain(COPY);
	});
});

describe("the Settings memory run", () => {
	test.each<[string, WindowRecord]>([
		[
			"from other sources",
			edited((r) => {
				r.settings_memory.host_inputs = "sha256:other";
			}),
		],
		[
			"where the closed window stays",
			swap(
				"settings_memory",
				/(RESULT mode=release .*window_retained_after_hide=)false/,
				"$1true",
			),
		],
		[
			"whose control releases the window too",
			swap(
				"settings_memory",
				/(RESULT mode=retain .*window_retained_after_hide=)true/,
				"$1false",
			),
		],
		[
			"that ends above the retain mode",
			swap(
				"settings_memory",
				/(RESULT mode=release .* footprint_end=)\d+/,
				"$19999999999",
			),
		],
		[
			"with fewer than 20 openings",
			swap("settings_memory", /iterations=30/g, "iterations=19"),
		],
		[
			"with modes of unequal length",
			swap("settings_memory", "iterations=30", "iterations=40"),
		],
		[
			"where a changed setting did not persist",
			swap("settings_memory", "copy_on_select=false", "copy_on_select=true"),
		],
		[
			"that did not finish",
			swap("settings_memory", "Settings memory benchmark completed.", "ERROR"),
		],
	])("%s ends no wait", (_, broken) => {
		expect(ended(broken)).not.toContain(MEMORY);
		expect(windowFindings(broken, facts).length).toBeGreaterThan(0);
	});
});

describe("the image layout", () => {
	test.each<[string, WindowRecord]>([
		[
			"of another image",
			edited((r) => {
				r.dmg_layout.image_sha256 = "d".repeat(64);
			}),
		],
		[
			"without Finder",
			swap(
				"dmg_layout",
				"OK: window size matches (600x660)",
				"! Finder geometry check skipped (--skip-finder-check)",
			),
		],
		[
			"with a part out of place",
			swap("dmg_layout", "OK: YEN.app position", "X: YEN.app position"),
		],
		[
			"that did not pass",
			swap("dmg_layout", "DMG layout verification passed.", ""),
		],
	])("%s ends no wait", (_, broken) => {
		expect(ended(broken)).not.toContain(LAYOUT);
		expect(windowFindings(broken, facts).length).toBeGreaterThan(0);
	});
});
