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
	countUnder,
	fileDigest,
	parseRunLog,
	RECORD_PATH,
	ROWS_PATH,
	RULE,
	type RunEntry,
	recordFindings,
	rowsText,
	SCRIPTS,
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
		},
		commit: "0123456789abcdef0123456789abcdef01234567",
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
		].join("\n");
		expect(countUnder(dump, "/private/tmp/s/w24")).toBe(2);
		expect(countUnder(dump, "/private/tmp/s")).toBe(3);
		expect(countUnder(dump, "/Applications/YEN.app")).toBe(1);
		expect(countUnder(dump, "/private/tmp/none")).toBe(0);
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
		expect(r.fields.unregistered).toBe("2");
		expect(r.fields.remaining).toBe("0");
		expect(r.fields.out).toBe("rebuild/build/root-u.json");
	});

	test("parseRunLog keeps a FAIL line without fields, and no marker as null", () => {
		const r = parseRunLog(
			"FAIL|budget-build|disk below floor\n",
			"budget-build",
		);
		expect(r.status).toBe("FAIL");
		expect(r.exit).toBeNull();
		expect(r.fields).toEqual({});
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
