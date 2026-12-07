// The unregister-run record (`_docs/16-rebuild.md` → Unregister runs): each
// rule of `59-unregister-runs.ts --check` fails on the mistake it exists to
// catch, from a fixture tree with one field of a valid record broken.
// Offline: no build, no LaunchServices read.

import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
} from "../scripts/lib/rebuild-data";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";
import {
	countsFrom,
	countUnder,
	entryFrom,
	fileDigest,
	parseRunLog,
	pathCount,
	RECORD_PATH,
	ROWS_PATH,
	RULE,
	type RunEntry,
	type RunSamples,
	recordFindings,
	rowsText,
	type Sample,
	SCRIPTS,
	sampleProblems,
	sourcesOf,
	type UnregisterRecord,
} from "../scripts/rebuild/lib/unregister-runs";

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const PRIVACY = { userNames: ["fixtureuser"], hostNames: ["fixture-host"] };

/** A tree holding the five source files with stand-in content. */
function fixtureTree(): string {
	const root = mkdtempSync(join(tmpdir(), "unregister-runs-"));
	temps.push(root);
	const files = new Set(Object.keys(SCRIPTS).flatMap((s) => sourcesOf(s)));
	for (const path of files) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), `// ${path}\n`);
	}
	return root;
}

function entry(root: string, script: string): RunEntry {
	const spec = SCRIPTS[script] as (typeof SCRIPTS)[string];
	const sources: Record<string, string> = {};
	for (const p of sourcesOf(script)) sources[p] = fileDigest(root, p) as string;
	const unregistered = spec.builds_app ? 3 : 0;
	return {
		script,
		file: spec.file,
		builds_app: spec.builds_app,
		status: "RAN",
		exit: 0,
		unregistered,
		remaining: 0,
		fields: { unregistered: String(unregistered), remaining: "0" },
		counts: {
			work_before: 0,
			work_peak_during: unregistered,
			samples_during: 4,
			work_after: 0,
			work_after_removal: 0,
			scratch_before: 0,
			scratch_after: 0,
			installed_app_before: 2,
			installed_app_after: 2,
			database_paths_before: 2202,
			database_paths_after: 2202,
		},
		sources,
	};
}

function validRecord(root: string): UnregisterRecord {
	return {
		evidence: "executed",
		rule: RULE,
		runs: ["24", "27", "82"].map((s) => entry(root, s)),
	};
}

/** The findings of a record after `edit`, with the rows derived from the edited record unless `rows` is given. */
function findingsAfter(
	edit: (r: UnregisterRecord, root: string) => void,
	rows?: string,
): string[] {
	const root = fixtureTree();
	const record = validRecord(root);
	edit(record, root);
	return recordFindings(
		root,
		canonicalJson(record),
		rows ?? rowsText(record),
		PRIVACY,
	);
}

function run(record: UnregisterRecord, script: string): RunEntry {
	return record.runs.find((r) => r.script === script) as RunEntry;
}

describe("the record check", () => {
	test("a valid record has no finding", () => {
		expect(findingsAfter(() => undefined)).toEqual([]);
	});

	test("a script of the three with no run fails", () => {
		const f = findingsAfter((r) => {
			r.runs = r.runs.filter((x) => x.script !== "82");
		});
		expect(f).toEqual(["82: no run recorded"]);
	});

	test("a run whose remaining is not 0 fails", () => {
		const f = findingsAfter((r) => {
			run(r, "24").remaining = 1;
		});
		expect(f).toEqual(["24: remaining=1, not 0"]);
	});

	test("a run whose receipt has no remaining field fails", () => {
		const f = findingsAfter((r) => {
			run(r, "27").remaining = null;
		});
		expect(f).toEqual(["27: remaining=null, not 0"]);
	});

	test("a run whose exit is not 0 fails", () => {
		const f = findingsAfter((r) => {
			run(r, "82").exit = 1;
		});
		expect(f).toEqual(["82: exit=1, not 0"]);
	});

	test("a run that printed FAIL fails", () => {
		const f = findingsAfter((r) => {
			run(r, "27").status = "FAIL";
		});
		expect(f).toEqual(["27: status=FAIL, not RAN"]);
	});

	test("an app-building script with unregistered=0 fails", () => {
		const f = findingsAfter((r) => {
			run(r, "24").unregistered = 0;
		});
		expect(f).toEqual(["24: builds YEN.app but unregistered=0"]);
	});

	test("the app-building rule follows the script, not the record's builds_app", () => {
		const f = findingsAfter((r) => {
			const x = run(r, "82");
			x.unregistered = 0;
			x.builds_app = false;
		});
		expect(f).toEqual([
			"82: builds_app=false, but the script builds YEN.app",
			"82: builds YEN.app but unregistered=0",
		]);
	});

	test("the library-only script may remove nothing", () => {
		const f = findingsAfter((r) => {
			run(r, "27").unregistered = 0;
		});
		expect(f).toEqual([]);
	});

	test("a record left under the work folder after the run fails", () => {
		const f = findingsAfter((r) => {
			run(r, "24").counts.work_after = 2;
		});
		expect(f).toEqual(["24: work_after=2, not 0"]);
	});

	test("a record left after the work folder was removed fails", () => {
		const f = findingsAfter((r) => {
			run(r, "82").counts.work_after_removal = 1;
		});
		expect(f).toEqual(["82: work_after_removal=1, not 0"]);
	});

	test("a record left under the scratch folder fails", () => {
		const f = findingsAfter((r) => {
			run(r, "27").counts.scratch_after = 1;
		});
		expect(f).toEqual(["27: scratch_after=1, not 0"]);
	});

	test("a work folder that held a record before the run fails", () => {
		const f = findingsAfter((r) => {
			run(r, "24").counts.work_before = 1;
		});
		expect(f).toEqual(["24: work_before=1, not 0"]);
	});

	test("a change at the installed app's path fails", () => {
		const f = findingsAfter((r) => {
			run(r, "82").counts.installed_app_after = 1;
		});
		expect(f).toEqual([
			"82: installed_app_after=1, but installed_app_before=2",
		]);
	});

	test("a change in the database's count of bundle paths fails", () => {
		const f = findingsAfter((r) => {
			run(r, "82").counts.database_paths_after = 2203;
		});
		expect(f).toEqual([
			"82: database_paths_after=2203, but database_paths_before=2202",
		]);
		const fewer = findingsAfter((r) => {
			run(r, "24").counts.database_paths_after = 2201;
		});
		expect(fewer).toEqual([
			"24: database_paths_after=2201, but database_paths_before=2202",
		]);
	});

	test("a second run of one script is held to the rules too", () => {
		const f = findingsAfter((r, root) => {
			const second = entry(root, "24");
			second.remaining = 1;
			r.runs.push(second);
		});
		expect(f).toEqual(["24: remaining=1, not 0"]);
	});

	test("a run from another library source fails", () => {
		const f = findingsAfter((_r, root) => {
			writeFileSync(
				join(root, "scripts/rebuild/lib/app-registration.ts"),
				"// changed\n",
			);
		});
		expect(f).toEqual([
			"24: scripts/rebuild/lib/app-registration.ts digest differs from the tree's",
			"27: scripts/rebuild/lib/app-registration.ts digest differs from the tree's",
			"82: scripts/rebuild/lib/app-registration.ts digest differs from the tree's",
		]);
	});

	test("a run from another script source fails", () => {
		const f = findingsAfter((_r, root) => {
			writeFileSync(join(root, "scripts/rebuild/27-offline-rebuild.ts"), "x\n");
		});
		expect(f).toEqual([
			"27: scripts/rebuild/27-offline-rebuild.ts digest differs from the tree's",
		]);
	});

	test("a run that records no digest of a source fails", () => {
		const f = findingsAfter((r) => {
			const x = run(r, "24");
			x.sources = Object.fromEntries(
				Object.entries(x.sources).filter(
					([p]) => p !== "scripts/rebuild/lib/build-unregister.ts",
				),
			);
		});
		expect(f).toEqual([
			"24: scripts/rebuild/lib/build-unregister.ts digest differs from the tree's",
		]);
	});

	test("a private token in the record fails", () => {
		const f = findingsAfter((r) => {
			run(r, "82").fields.out = "/Users/fixtureuser/work";
		});
		expect(f).toEqual([
			"rebuild/build/unregister-runs.json: home path",
			"rebuild/build/unregister-runs.json: user name",
		]);
	});

	test("rows that differ from the record fail", () => {
		const root = fixtureTree();
		const record = validRecord(root);
		const stale = rowsText({ ...record, runs: record.runs.slice(0, 2) });
		expect(recordFindings(root, canonicalJson(record), stale, PRIVACY)).toEqual(
			["rebuild/rows/unregister-runs.jsonl is stale"],
		);
		expect(recordFindings(root, canonicalJson(record), null, PRIVACY)).toEqual([
			"rebuild/rows/unregister-runs.jsonl is stale",
		]);
	});
});

describe("the readers", () => {
	test("countUnder counts each bundle path once, in either spelling, and not a sibling folder", () => {
		const dump = [
			"path:                       /private/tmp/s/w24/root-u/YEN.app (0x1a2b)",
			"path:                       /private/tmp/s/w24/root-u/YEN.app (0x1a2b)",
			"path:                       /tmp/s/w24/root-u/YEN.app/Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app (0x1a2c)",
			"path:                       /private/tmp/s/w24b/YEN.app (0x1a2d)",
			"path:                       /Applications/YEN.app (0x0001)",
			"name:                       YEN",
			"name:                       /private/tmp/s/w24/Named.app",
			"path:                       /var/folders/x/T/w/YEN.app (0x1a2e)",
			"path:                       relative/Other.app (0x1a2f)",
		].join("\n");
		expect(countUnder(dump, "/private/tmp/s/w24")).toBe(2);
		expect(countUnder(dump, "/private/tmp/s/w24/")).toBe(2);
		expect(countUnder(dump, "/private/tmp/s")).toBe(3);
		expect(countUnder(dump, "/Applications/YEN.app")).toBe(1);
		expect(countUnder(dump, "/private/tmp/none")).toBe(0);
		expect(countUnder(dump, "/private/var/folders/x/T/w")).toBe(1);
		// Five distinct absolute bundle paths; a name line and a relative path are none.
		expect(pathCount(dump)).toBe(5);
		expect(pathCount("name: YEN\npath: relative/Other.app\n")).toBe(0);
	});

	test("parseRunLog reads the receipt's fields and the last exit marker", () => {
		const log = [
			"building",
			"RAN|clean-root|name=u steps=9 unregistered=2 remaining=0 out=rebuild/build/root-u.json",
			"exit=0",
		].join("\n");
		const r = parseRunLog(log, "clean-root");
		expect(r.status).toBe("RAN");
		expect(r.exit).toBe(0);
		expect(r.fields.name).toBe("u");
		expect(r.fields.unregistered).toBe("2");
		expect(r.fields.remaining).toBe("0");
		expect(r.fields.out).toBe("rebuild/build/root-u.json");
	});

	test("parseRunLog takes the last receipt line and the last exit marker", () => {
		const log = [
			"RAN|clean-root|name=a unregistered=1 remaining=1",
			"exit=1",
			"RAN|clean-root|name=u unregistered=2 remaining=0",
			"exit=0",
		].join("\n");
		const r = parseRunLog(log, "clean-root");
		expect(r.exit).toBe(0);
		expect(r.fields).toEqual({ name: "u", unregistered: "2", remaining: "0" });
	});

	test("parseRunLog counts only a whole exit= line as the marker", () => {
		const log = [
			"RAN|clean-root|name=u unregistered=2 remaining=0",
			"check negative_exit=3",
			"negative_exit=3",
			"note: exit=7 seen",
		].join("\n");
		expect(parseRunLog(log, "clean-root").exit).toBeNull();
	});

	test("parseRunLog keeps a field whose name holds a digit", () => {
		const r = parseRunLog(
			"RAN|offline-rebuild|rebuilt_sha256=15f7f6f5bc53 zig=0.17.0 unregistered=0 remaining=0 sha256=4e002dbef565\nexit=0\n",
			"offline-rebuild",
		);
		expect(r.fields).toEqual({
			rebuilt_sha256: "15f7f6f5bc53",
			zig: "0.17.0",
			unregistered: "0",
			remaining: "0",
			sha256: "4e002dbef565",
		});
	});

	test("parseRunLog keeps a FAIL line without fields, and no marker as null", () => {
		const r = parseRunLog(
			"FAIL|budget-build|step=build unregistered=2 remaining=0 disk below floor\n",
			"budget-build",
		);
		expect(r.status).toBe("FAIL");
		expect(r.exit).toBeNull();
		expect(r.fields).toEqual({});
	});
});

/** A sample of script 24's work folder; `over` changes single fields. */
function sample(over: Partial<Sample> = {}): Sample {
	return {
		script: "24",
		sources: { "scripts/rebuild/24-clean-root.ts": "aa" },
		work: 0,
		scratch: 0,
		installed_app: 2,
		dump_paths: 2202,
		work_path: "/private/tmp/s/w24",
		scratch_path: "/private/tmp/s",
		...over,
	};
}

function samples(over: Partial<RunSamples> = {}): RunSamples {
	return {
		before: sample(),
		during: [sample({ work: 2 })],
		after: sample(),
		removed: sample(),
		...over,
	};
}

describe("the samples of one run", () => {
	test("each count comes from its own sample", () => {
		const counts = countsFrom({
			before: sample({ work: 1, scratch: 2, installed_app: 3, dump_paths: 10 }),
			during: [sample({ work: 4 }), sample({ work: 6 }), sample({ work: 5 })],
			after: sample({
				work: 7,
				scratch: 70,
				installed_app: 71,
				dump_paths: 72,
			}),
			removed: sample({
				work: 8,
				scratch: 9,
				installed_app: 11,
				dump_paths: 12,
			}),
		});
		expect(counts).toEqual({
			work_before: 1,
			work_peak_during: 6,
			samples_during: 3,
			work_after: 7,
			work_after_removal: 8,
			scratch_before: 2,
			scratch_after: 9,
			installed_app_before: 3,
			installed_app_after: 11,
			database_paths_before: 10,
			database_paths_after: 12,
		});
	});

	test("no sample during the run gives a peak of 0 from 0 samples", () => {
		const counts = countsFrom(samples({ during: [] }));
		expect([counts.work_peak_during, counts.samples_during]).toEqual([0, 0]);
	});

	test("samples of one run of the script have no problem", () => {
		expect(sampleProblems("24", samples())).toEqual([]);
	});

	test("a sample of another script is refused", () => {
		expect(
			sampleProblems("24", samples({ before: sample({ script: "82" }) })),
		).toEqual(["--before is a sample of 82"]);
		expect(
			sampleProblems("24", samples({ removed: sample({ script: "27" }) })),
		).toEqual(["--removed is a sample of 27"]);
	});

	test("a sample that read no dump is refused", () => {
		expect(
			sampleProblems("24", samples({ after: sample({ dump_paths: 0 }) })),
		).toEqual(["--after read no dump"]);
	});

	test("a sample of another work folder is refused", () => {
		const other = { work_path: "/private/tmp/s/w82" };
		expect(sampleProblems("24", samples({ after: sample(other) }))).toEqual([
			"--after samples another work folder than --before",
		]);
		expect(sampleProblems("24", samples({ removed: sample(other) }))).toEqual([
			"--removed samples another work folder than --before",
		]);
	});

	test("a sample of another scratch folder is refused", () => {
		expect(
			sampleProblems(
				"24",
				samples({ removed: sample({ scratch_path: "/private/tmp/t" }) }),
			),
		).toEqual(["--removed samples another scratch folder than --before"]);
	});

	test("a sample during the run of another script, folder or no dump is refused", () => {
		const problem = [
			"--during holds a sample of another script, of another folder or with no dump",
		];
		for (const bad of [
			sample({ script: "82" }),
			sample({ work_path: "/private/tmp/s/w82" }),
			sample({ scratch_path: "/private/tmp/t" }),
			sample({ dump_paths: 0 }),
		])
			expect(
				sampleProblems("24", samples({ during: [sample(), bad] })),
			).toEqual(problem);
	});

	test("the entry takes its receipt from the log and its sources from the first sample", () => {
		const run = parseRunLog(
			"RAN|clean-root|name=u unregistered=2 remaining=0\nexit=0\n",
			"clean-root",
		);
		const e = entryFrom(
			"24",
			{ ...run, exit: 0, status: "RAN" },
			samples({ removed: sample({ sources: { other: "bb" } }) }),
		);
		expect(e).toEqual({
			script: "24",
			file: "scripts/rebuild/24-clean-root.ts",
			builds_app: true,
			status: "RAN",
			exit: 0,
			unregistered: 2,
			remaining: 0,
			fields: { name: "u", unregistered: "2", remaining: "0" },
			counts: countsFrom(samples()),
			sources: { "scripts/rebuild/24-clean-root.ts": "aa" },
		});
	});

	test("a receipt field that is no number is recorded as null", () => {
		const run = parseRunLog(
			"RAN|budget-build|unregistered=two\nexit=0\n",
			"budget-build",
		);
		const e = entryFrom("82", { ...run, exit: 0, status: "RAN" }, samples());
		expect([e.unregistered, e.remaining]).toEqual([null, null]);
	});

	test("the entry says what the script builds from the script table", () => {
		const run = parseRunLog(
			"RAN|offline-rebuild|unregistered=0 remaining=0\nexit=0\n",
			"offline-rebuild",
		);
		const e = entryFrom("27", { ...run, exit: 0, status: "RAN" }, samples());
		expect([e.file, e.builds_app]).toEqual([
			"scripts/rebuild/27-offline-rebuild.ts",
			false,
		]);
	});
});

describe("the committed record", () => {
	test("passes every rule against this tree", () => {
		const record = readFileSync(join(REPO_ROOT, RECORD_PATH), "utf8");
		const rows = readFileSync(join(REPO_ROOT, ROWS_PATH), "utf8");
		expect(
			recordFindings(REPO_ROOT, record, rows, machinePrivacyContext()),
		).toEqual([]);
		const runs = (JSON.parse(record) as UnregisterRecord).runs;
		expect(runs.map((r) => [r.script, r.remaining])).toEqual([
			["24", 0],
			["27", 0],
			["82", 0],
		]);
	});
});
