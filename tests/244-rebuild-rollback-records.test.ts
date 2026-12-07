import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
} from "../scripts/lib/rebuild-data";
import {
	ARCHIVE_RECORD,
	manifestFindings,
} from "../scripts/rebuild/lib/rollback-archive";
import { BUNDLE_RECORD } from "../scripts/rebuild/lib/rollback-compare";
import {
	archivePins,
	auditedPackages,
	committedManifest,
} from "../scripts/rebuild/lib/rollback-pins";
import {
	CONTROLS_RECORD,
	evidenceFindings,
	judge,
	ROOT_RECORD,
	type RootRecord,
	rootFindings,
} from "../scripts/rebuild/lib/rollback-record";
import { buildUnderProfile } from "../scripts/rebuild/lib/rollback-run";

const ROOT = join(import.meta.dir, "..");
const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the committed records", () => {
	test("have no finding, and every comparison covers the release's 484 paths", () => {
		const { findings, comparisons } = judge();
		expect(findings).toEqual([]);
		expect(Object.values(comparisons).map((c) => c.paths)).toEqual([484, 484]);
	});

	test("explain every differing byte of the app, the plug-in and zmx", () => {
		const { links } = judge();
		expect(links.map((l) => l.path)).toEqual([
			"Contents/MacOS/yen",
			"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin",
			"zmx",
		]);
		expect(links.map((l) => l.unexplained)).toEqual([0, 0, 0]);
	});

	test("hold no name, path or address of this Mac", () => {
		for (const path of [
			ARCHIVE_RECORD,
			BUNDLE_RECORD,
			CONTROLS_RECORD,
			ROOT_RECORD,
		])
			expect(
				privacyFindings(read(path), path, machinePrivacyContext()),
			).toEqual([]);
	});

	test("name the published release, its app commit and every audited Zig package", () => {
		const { manifest } = committedManifest();
		expect(manifestFindings(manifest, archivePins())).toEqual([]);
		expect(manifest.release).toBe("1.313");
		const packages = manifest.files.filter((f) => f.role === "zig-package");
		expect(packages.map((f) => f.pin.value).sort()).toEqual(
			auditedPackages().zmx,
		);
	});
});

describe("the offline build's record", () => {
	const tree = () => ({
		manifestText: committedManifest().text,
		pins: archivePins(),
		audited: auditedPackages(),
	});
	const changed = (edit: (r: RootRecord) => void): string[] => {
		const r = JSON.parse(read(ROOT_RECORD)) as RootRecord;
		edit(r);
		return rootFindings(r, tree());
	};

	test("stands for this tree", () => {
		expect(changed(() => undefined)).toEqual([]);
	});

	test("another archive", () => {
		expect(
			changed((r) => {
				r.archive_sha256 = "0".repeat(64);
			}),
		).toEqual(["the offline build used another archive manifest"]);
	});

	test("other declared inputs", () => {
		expect(
			changed((r) => {
				r.declared_inputs_sha256 = "0".repeat(64);
			}),
		).toEqual(["the offline build used other declared inputs"]);
	});

	test("a profile that allows the network", () => {
		expect(
			changed((r) => {
				r.profile = r.profile.replace("(deny network*)\n", "");
			}),
		).toEqual(["the offline build ran under another profile"]);
	});

	test("another Xcode", () => {
		expect(
			changed((r) => {
				r.toolchain.xcode_build = "X0";
			}),
		).toEqual(["toolchain xcode_build is X0; the manifest declares 27B52"]);
	});

	test("no listing of the operator's folders", () => {
		expect(
			changed((r) => {
				r.isolation = [];
			}),
		).toEqual(["no operator folder was listed"]);
	});

	test("one operator folder that was not listed", () => {
		expect(
			changed((r) => {
				r.isolation = r.isolation.filter(
					(i) => i.location !== "operator Zig global cache",
				);
			}),
		).toEqual(["operator Zig global cache was not listed"]);
	});

	test("one operator folder with no control that shows it was hidden", () => {
		expect(
			changed((r) => {
				r.hidden_controls = r.hidden_controls.filter(
					(c) => c.label !== "operator DerivedData",
				);
			}),
		).toEqual(["no control shows that operator DerivedData was hidden"]);
	});

	test.each(["offline build", "comparison", "controls"] as const)(
		"a %s record that is not of an executed run",
		(name) => {
			const records = {
				"offline build": { evidence: "executed" },
				comparison: { evidence: "executed" },
				controls: { evidence: "executed" },
			};
			expect(evidenceFindings(records)).toEqual([]);
			expect(
				evidenceFindings({ ...records, [name]: { evidence: "asserted" } }),
			).toEqual([`the ${name} record is not of an executed run`]);
		},
	);

	test("a file in an operator folder that names the root", () => {
		expect(
			changed((r) => {
				const row = r.isolation.find(
					(i) => i.location === "operator Zig global cache",
				);
				if (row) row.files_naming_root = 1;
			}),
		).toHaveLength(1);
	});

	test("an app build that removed no LaunchServices record", () => {
		expect(
			changed((r) => {
				r.unregistered = "unregistered=0 remaining=0";
			}),
		).toEqual(['the LaunchServices receipt is "unregistered=0 remaining=0"']);
	});

	test("a LaunchServices record that stayed", () => {
		expect(
			changed((r) => {
				r.unregistered = "unregistered=2 remaining=1";
			}),
		).toHaveLength(1);
	});

	test("a cache that held something before the archive filled it", () => {
		expect(
			changed((r) => {
				r.caches.before["home Zig cache"] = 3;
			}),
		).toEqual(["home Zig cache held 3 entries before the build"]);
	});

	test("caches nobody listed", () => {
		expect(
			changed((r) => {
				r.caches.before = {};
			}),
		).toEqual(["no cache was listed before the build"]);
	});

	test("another set of engine packages", () => {
		expect(
			changed((r) => {
				r.caches.zig_packages.engine.pop();
			}),
		).toEqual([
			"the engine build unpacked other Zig packages than the audited root",
		]);
	});

	test("another set of zmx packages", () => {
		expect(
			changed((r) => {
				r.caches.zig_packages.zmx.push("extra");
			}),
		).toEqual([
			"the zmx build unpacked other Zig packages than the audited root",
		]);
	});

	test("a step, a fetch control or a hidden folder that fails its own rule", () => {
		expect(
			changed((r) => {
				r.steps.pop();
			}),
		).toHaveLength(1);
		expect(
			changed((r) => {
				r.fetch_controls.pop();
			}),
		).toHaveLength(1);
		expect(
			changed((r) => {
				const c = r.hidden_controls[0];
				if (c) c.inside = "listed";
			}),
		).toHaveLength(1);
	});
});

describe("the whole check reads what each record says of its run", () => {
	/** The checkout through links, with a real copy of the rollback records alone. */
	function checkoutWith(file: string, edit: (text: string) => string): string {
		const top = mkdtempSync(join(tmpdir(), "yen-244-"));
		temps.push(top);
		let from = ROOT;
		let to = top;
		for (const own of ["rebuild", "build", "rollback"]) {
			for (const name of readdirSync(from))
				if (name !== own) symlinkSync(join(from, name), join(to, name));
			from = join(from, own);
			to = join(to, own);
			mkdirSync(to);
		}
		cpSync(from, to, { recursive: true });
		const path = join(top, file);
		const text = readFileSync(path, "utf8");
		const changed = edit(text);
		expect(changed).not.toBe(text);
		writeFileSync(path, changed);
		return top;
	}

	test.each([
		["offline build", ROOT_RECORD],
		["comparison", BUNDLE_RECORD],
		["controls", CONTROLS_RECORD],
	])("the %s record", (name, file) => {
		const root = checkoutWith(file, (t) =>
			t.replace('"evidence": "executed"', '"evidence": "asserted"'),
		);
		expect(judge(root).findings).toEqual([
			`the ${name} record is not of an executed run`,
		]);
	});
});

describe("the LaunchServices records of the offline root", () => {
	const DIR = "/Users/dev/scratch/root-a";

	test("go after a build that worked", () => {
		const events: string[] = [];
		const field = buildUnderProfile(
			DIR,
			() => events.push("build"),
			(dir) => {
				events.push(`unregister ${dir}`);
				return ["a", "b"];
			},
		);
		expect(events).toEqual(["build", `unregister ${DIR}`]);
		expect(field).toBe("unregistered=2 remaining=0");
	});

	test("go after a build that failed, which still fails", () => {
		const events: string[] = [];
		expect(() =>
			buildUnderProfile(
				DIR,
				() => {
					throw new Error("the build failed");
				},
				() => {
					events.push("unregister");
					return [];
				},
			),
		).toThrow("the build failed");
		expect(events).toEqual(["unregister"]);
	});
});
