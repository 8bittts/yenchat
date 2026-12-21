// The release gate checks every bundled resource class the app needs.
//
// scripts/lib/bundle-required-resources.sh reads the tracked list
// scripts/lib/bundle-required-resources.txt and fails closed, naming each
// missing path; scripts/05-detect-failures.sh runs it on the built app.
// The list must cover every bundle path the inventory records for the build
// duties below (rebuild/rows/bundle-paths.jsonl, rebuild/rows/build-duties.jsonl),
// so it cannot drift from what YEN 1.313 shipped. The fingerprint scan
// (scripts/13-scan-artifact-fingerprints.sh) must fail on an app bundle with
// no locale catalogs instead of scanning fewer payloads.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	memberships,
	readInventoryData,
} from "../scripts/rebuild/70-inventory-coverage";
import { addOwnExecutables } from "./fixtures/own-executables";

const repoRoot = process.cwd();
const LIB = join(repoRoot, "scripts/lib/bundle-required-resources.sh");
const LIST_REL = "scripts/lib/bundle-required-resources.txt";
const LIST_NAME = "bundle-required-resources.txt";
const SCANNER = join(repoRoot, "scripts/13-scan-artifact-fingerprints.sh");
const GATE = join(repoRoot, "scripts/05-detect-failures.sh");

// Each build-duty row whose bundle paths the release gate must check, and the
// class name its list entries carry. BRS-shaders has no bundle path: the
// engine compiles the shaders into its library.
const CLASSES: Record<string, string> = {
	"BRS-terminfo": "terminfo",
	"BRS-interface-nibs": "interface-nibs",
	"BRS-engine-share-resources": "engine-share",
	"BRS-icons-asset-catalogs": "icons",
	"BRS-info-plist-version": "info-plist",
	"BRS-applescript-dictionary": "applescript",
	"BRS-cli-resources": "cli-resources",
	"BRS-locales": "locales",
};

interface BundlePath {
	id: string;
	path: string;
	type: string;
}

interface Duty {
	id: string;
	bundle_paths: string[];
}

interface Entry {
	cls: string;
	kind: string;
	path: string;
	min: number;
}

function jsonl<T>(rel: string): T[] {
	return readFileSync(join(repoRoot, rel), "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line) as T);
}

const bundleRows = new Map(
	jsonl<BundlePath>("rebuild/rows/bundle-paths.jsonl").map((row) => [
		row.id,
		row,
	]),
);
const duties = new Map(
	jsonl<Duty>("rebuild/rows/build-duties.jsonl").map((row) => [row.id, row]),
);

// The inventory rows of each gated duty, keyed by duty id.
function dutyPaths(): Map<string, BundlePath[]> {
	const out = new Map<string, BundlePath[]>();
	for (const id of Object.keys(CLASSES)) {
		const duty = duties.get(id);
		expect(duty, `${id} is missing from build-duties.jsonl`).toBeDefined();
		const rows = (duty?.bundle_paths ?? []).map((bnd) => {
			const row = bundleRows.get(bnd);
			expect(row, `${id} names unknown ${bnd}`).toBeDefined();
			return row as BundlePath;
		});
		out.set(id, rows);
	}
	return out;
}

function readList(): Entry[] {
	return readFileSync(join(repoRoot, LIST_REL), "utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("#"))
		.map((line) => {
			const [cls = "", kind = "", path = "", min = ""] = line.split(/\s+/);
			return { cls, kind, path, min: min === "" ? 0 : Number(min) };
		});
}

// An entry covers an inventory path when it names it, when the path lies in a
// folder entry (counted by its minimum), or when the path is a folder that
// holds a checked entry, which cannot exist without it.
function covers(entry: Entry, row: BundlePath): boolean {
	if (entry.path === row.path) return true;
	if (row.path.startsWith(`${entry.path}/`)) return entry.kind === "dir";
	return row.type === "dir" && entry.path.startsWith(`${row.path}/`);
}

function filesUnder(rows: BundlePath[], folder: string): number {
	return rows.filter(
		(row) => row.type === "file" && row.path.startsWith(`${folder}/`),
	).length;
}

function withTempDir(fn: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "yen-required-resources-"));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// A bundle holding every inventory path of the gated duties, as empty files
// and folders: the 1.313 shape of these classes, independent of the list.
function fixtureApp(dir: string, name: string): string {
	const app = join(dir, name, "YEN.app");
	for (const rows of dutyPaths().values()) {
		for (const row of rows) {
			if (row.type === "dir") {
				mkdirSync(join(app, row.path), { recursive: true });
			} else {
				mkdirSync(join(app, row.path, ".."), { recursive: true });
				writeFileSync(join(app, row.path), "");
			}
		}
	}
	return app;
}

function runCheck(app: string, list?: string): string {
	const res = spawnSync(
		"/bin/bash",
		[
			"-c",
			'source "$1"; verify_bundle_required_resources "$2" ${3:+"$3"}; echo "status=$?"',
			"bash",
			LIB,
			app,
			list ?? "",
		],
		{
			encoding: "utf8",
			env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
		},
	);
	return `${res.stdout}${res.stderr}`;
}

/**
 * The 1.313 bundle paths whose inventory group a product decision retired
 * (`_docs/16-rebuild.md` → Retired rows): the build no longer makes them, so
 * the gate requires none of them.
 */
function retiredBundlePaths(): Set<string> {
	const data = readInventoryData(repoRoot);
	const retired = new Set(
		data.groups
			.filter(
				(g) => g.disposition === "retire" && typeof g.retirement === "string",
			)
			.map((g) => String(g.id)),
	);
	const out = new Set<string>();
	for (const [key, groups] of memberships(data))
		if (
			key.startsWith("bundle-paths:") &&
			groups.length > 0 &&
			groups.every((g) => retired.has(g))
		)
			out.add(key.slice("bundle-paths:".length));
	return out;
}

/**
 * The 1.313 bundle paths only a macOS below 27 could load. The host no longer
 * holds their source, so the build cannot make them.
 */
const BELOW_FLOOR: Record<string, string> = {
	"Contents/Resources/TerminalTabsTitlebarVentura.nib":
		"yen-app/inherited/macos/Sources/Features/Terminal/Window Styles/TerminalTabsTitlebarVentura.xib",
};

describe("the required resource list", () => {
	test("every inventory path of each gated duty has a list entry, except a path a product decision retired or macOS 27 cannot reach", () => {
		const entries = readList();
		const retired = retiredBundlePaths();
		expect(retired.size).toBeGreaterThan(0);
		for (const [path, source] of Object.entries(BELOW_FLOOR)) {
			const row = [...bundleRows.values()].find((r) => r.path === path);
			expect(row, `${path} is not an inventory path`).toBeDefined();
			expect(existsSync(join(repoRoot, source)), source).toBe(false);
			retired.add((row as BundlePath).id);
		}
		const uncovered: string[] = [];
		for (const [id, rows] of dutyPaths()) {
			const cls = CLASSES[id] as string;
			expect(
				entries.filter((entry) => entry.cls === cls).length,
				`class ${cls} (${id}) has no entry in ${LIST_REL}`,
			).toBeGreaterThan(0);
			for (const row of rows) {
				if (retired.has(row.id)) {
					expect(
						entries.some((entry) => entry.path === row.path),
						`${LIST_REL} requires retired ${row.path}`,
					).toBe(false);
					continue;
				}
				if (!entries.some((entry) => covers(entry, row))) {
					uncovered.push(`${id} ${row.id} ${row.path}`);
				}
			}
		}
		expect(uncovered, `add these paths to ${LIST_REL}`).toEqual([]);
	});

	test("every entry is well formed and names an inventory path of its class", () => {
		const entries = readList();
		const classes = new Set(Object.values(CLASSES));
		const byPath = new Map(
			[...bundleRows.values()].map((row) => [row.path, row]),
		);
		const paths = dutyPaths();
		expect(entries.length).toBeGreaterThan(0);
		for (const entry of entries) {
			const label = `${LIST_REL}: ${entry.cls} ${entry.kind} ${entry.path}`;
			expect(classes.has(entry.cls), label).toBe(true);
			expect(["file", "dir"], label).toContain(entry.kind);
			expect(entry.path.startsWith("Contents/"), label).toBe(true);
			expect(byPath.get(entry.path)?.type, label).toBe(entry.kind);
			if (entry.kind === "file") {
				expect(entry.min, label).toBe(0);
				continue;
			}
			const id = Object.keys(CLASSES).find((key) => CLASSES[key] === entry.cls);
			const rows = paths.get(id as string) ?? [];
			// A folder minimum is at least one file and never more than 1.313 held.
			expect(entry.min, label).toBeGreaterThanOrEqual(1);
			expect(entry.min, label).toBeLessThanOrEqual(
				filesUnder(rows, entry.path),
			);
		}
		const keys = entries.map((entry) => entry.path);
		expect(new Set(keys).size).toBe(keys.length);
	});

	// 02-cli-resources.sh copies these source folders into the bundle whole,
	// so a removed CLI file fails here and not first in a release build.
	test("each CLI source folder holds at least its list minimum", () => {
		const sources: Record<string, string> = {
			"Contents/Resources/commands": "yen-cli/commands",
			"Contents/Resources/lib": "yen-cli/lib",
		};
		const folders = readList().filter(
			(entry) => entry.cls === "cli-resources" && entry.kind === "dir",
		);
		expect(folders.map((entry) => entry.path).sort()).toEqual(
			Object.keys(sources).sort(),
		);
		for (const entry of folders) {
			const source = sources[entry.path] as string;
			const files = readdirSync(join(repoRoot, source), {
				recursive: true,
				withFileTypes: true,
			}).filter((item) => item.isFile()).length;
			expect(
				files,
				`${source} holds ${files} files; lower the minimum of ${entry.path} in ${LIST_REL} when the removal is intended`,
			).toBeGreaterThanOrEqual(entry.min);
		}
	});
});

describe("verify_bundle_required_resources", () => {
	test("passes on a bundle holding every inventory path and counts what it checked", () => {
		withTempDir((dir) => {
			const out = runCheck(fixtureApp(dir, "complete"));
			expect(out).toContain("status=0");
			const classes = Object.keys(CLASSES).length;
			expect(out).toContain(
				`Verified required resources: ${readList().length} paths in ${classes} classes.`,
			);
		});
	});

	// One removed class per case; each must fail for its own class only.
	const removals: [string, string[]][] = [
		["terminfo", ["Contents/Resources/terminfo"]],
		["interface-nibs", ["Contents/Resources/MainMenu.nib"]],
		["engine-share", ["Contents/Resources/vim", "Contents/Resources/man"]],
		["icons", ["Contents/Resources/Assets.car"]],
		["info-plist", ["Contents/PkgInfo"]],
		["applescript", ["Contents/Resources/YEN.sdef"]],
		["cli-resources", ["Contents/Resources/lib"]],
		["locales", ["Contents/Resources/locale"]],
	];
	for (const [cls, paths] of removals) {
		test(`fails when the ${cls} class is missing and names only it`, () => {
			withTempDir((dir) => {
				const app = fixtureApp(dir, cls);
				for (const rel of paths) {
					rmSync(join(app, rel), { recursive: true, force: true });
				}
				const out = runCheck(app);
				expect(out).toContain("status=1");
				expect(out).toContain(`ERROR: [${cls}] `);
				for (const rel of paths) expect(out).toContain(rel);
				expect(out).toContain(LIST_NAME);
				const others = Object.values(CLASSES).filter((other) => other !== cls);
				expect(others.filter((other) => out.includes(`[${other}]`))).toEqual(
					[],
				);
			});
		});
	}

	test("fails when a folder holds fewer files than its minimum", () => {
		withTempDir((dir) => {
			const app = fixtureApp(dir, "short");
			const entry = readList().find((e) => e.cls === "locales");
			expect(entry?.kind).toBe("dir");
			const mo = (dutyPaths().get("BRS-locales") ?? []).filter(
				(row) => row.type === "file",
			);
			const keep = (entry?.min ?? 0) - 1;
			for (const row of mo.slice(keep)) rmSync(join(app, row.path));
			const out = runCheck(app);
			expect(out).toContain("status=1");
			expect(out).toContain(
				`ERROR: [locales] folder Contents/Resources/locale holds ${keep} files, expected at least ${entry?.min}`,
			);
		});
	});

	test("fails when a required file is a folder", () => {
		withTempDir((dir) => {
			const app = fixtureApp(dir, "type");
			rmSync(join(app, "Contents/PkgInfo"));
			mkdirSync(join(app, "Contents/PkgInfo"));
			const out = runCheck(app);
			expect(out).toContain("status=1");
			expect(out).toContain(
				"ERROR: [info-plist] missing file: Contents/PkgInfo",
			);
		});
	});

	test("fails closed on a bad bundle path or a bad list", () => {
		withTempDir((dir) => {
			const app = fixtureApp(dir, "lists");
			const notDir = join(dir, "not-a-bundle");
			writeFileSync(notDir, "");
			expect(runCheck(notDir)).toContain("status=1");
			expect(runCheck(notDir)).toContain("not a directory");
			expect(runCheck(join(dir, "absent.app"))).toContain("status=1");

			const absent = runCheck(app, join(dir, "absent.txt"));
			expect(absent).toContain("status=1");
			expect(absent).toContain("not readable");

			const empty = join(dir, "empty.txt");
			writeFileSync(empty, "# comments only\n\n");
			const emptyOut = runCheck(app, empty);
			expect(emptyOut).toContain("status=1");
			expect(emptyOut).toContain("checked no path");

			const malformed = join(dir, "malformed.txt");
			for (const line of [
				"terminfo file",
				"terminfo link Contents/PkgInfo",
				"locales dir Contents/Resources/locale",
				"locales dir Contents/Resources/locale zero",
				"icons file Contents/Resources/Assets.car 3",
				"icons file /Contents/Resources/Assets.car",
				"icons file Contents/Resources/../Assets.car",
				"icons file Contents/Resources/Assets.car extra 1",
				"locales dir Contents/Resources/locale 1 extra",
			]) {
				writeFileSync(malformed, `${line}\n`);
				const out = runCheck(app, malformed);
				expect(out, line).toContain("status=1");
				expect(out, line).toContain("malformed line 1");
			}
		});
	});
});

describe("the fingerprint scan requires locale catalogs in an app bundle", () => {
	function scanApp(
		dir: string,
		edit: (app: string) => void,
	): {
		status: number | null;
		stdout: string;
	} {
		const app = join(dir, "YEN.app");
		addOwnExecutables(app);
		const lc = join(app, "Contents/Resources/locale/de/LC_MESSAGES");
		mkdirSync(lc, { recursive: true });
		writeFileSync(join(lc, "com.yenchat.yen.mo"), "Project-Id-Version: YEN");
		// The scan also fails an app bundle with no text file to read.
		writeFileSync(join(app, "Contents/Info.plist"), "<plist/>");
		edit(app);
		const res = spawnSync(
			"bash",
			[SCANNER, "--app", app, "--gate-mode", "enforce", "--skip-codesig"],
			{ cwd: repoRoot, encoding: "utf8" },
		);
		return { status: res.status, stdout: res.stdout ?? "" };
	}

	test("passes with a clean catalog", () => {
		withTempDir((dir) => {
			const res = scanApp(dir, () => {
				// The fixture as built is the passing case.
			});
			expect(res.status).toBe(0);
			expect(res.stdout).toContain("remaining=0");
		});
	});

	test("fails when the locale folder is missing", () => {
		withTempDir((dir) => {
			const res = scanApp(dir, (app) =>
				rmSync(join(app, "Contents/Resources/locale"), { recursive: true }),
			);
			expect(res.status).toBe(2);
			expect(res.stdout).toContain(
				"locale:missing|app:Contents/Resources/locale|",
			);
		});
	});

	test("fails when the locale folder holds no catalog", () => {
		withTempDir((dir) => {
			const res = scanApp(dir, (app) =>
				rmSync(
					join(
						app,
						"Contents/Resources/locale/de/LC_MESSAGES/com.yenchat.yen.mo",
					),
				),
			);
			expect(res.status).toBe(2);
			expect(res.stdout).toContain(
				"locale:missing|app:Contents/Resources/locale|",
			);
		});
	});
});

describe("the release gate runs the check", () => {
	test("05-detect-failures sources the library and fails on it in the post-build section", () => {
		const s = readFileSync(GATE, "utf8");
		expect(s).toContain(
			'source "$REPO_ROOT/scripts/lib/bundle-required-resources.sh"',
		);
		const start = s.indexOf("# Check 1: Build Artifacts");
		const end = s.indexOf("# Release artifacts");
		const call = s.search(
			/if ! REQUIRED_RESOURCES_OUT=\$\(verify_bundle_required_resources "\$BUILT_APP" 2>&1\); then\n\s*fail /,
		);
		expect(start).toBeGreaterThan(0);
		expect(call).toBeGreaterThan(start);
		expect(call).toBeLessThan(end);
		expect(s).toMatch(
			/\[ -n "\$REQUIRED_RESOURCES_RECEIPT" \] \|\| fail "Required bundle resource check passed but printed no count"/,
		);
		expect(s).toMatch(
			/^gate_unit_ran build-artifacts ".*\$\{REQUIRED_RESOURCES_RECEIPT:-required_resources=unchecked\}.*"$/m,
		);
	});
});
