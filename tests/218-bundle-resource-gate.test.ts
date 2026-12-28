// The release gate checks every bundled resource class the app needs.
//
// scripts/lib/bundle-required-resources.sh reads the tracked list
// scripts/lib/bundle-required-resources.txt and fails closed, naming each
// missing path. The first finalize phase runs it before the upload (tests/546),
// scripts/05-detect-failures.sh on the built app, and 08-candidate-gates.ts on
// the candidate (tests/245).
// The list must cover every path of the classes below. The fingerprint scan
// (scripts/13-scan-artifact-fingerprints.sh) must fail on an app bundle with
// no locale catalogs instead of scanning fewer payloads.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { addOwnExecutables } from "./fixtures/own-executables";

const repoRoot = process.cwd();
const LIB = join(repoRoot, "scripts/lib/bundle-required-resources.sh");
const LIST_REL = "scripts/lib/bundle-required-resources.txt";
const LIST_NAME = "bundle-required-resources.txt";
const SCANNER = join(repoRoot, "scripts/13-scan-artifact-fingerprints.sh");

// The bundle paths of each class. The fixture holds the paths that no folder
// of this repository lists; the CLI paths come from the CLI sources, which
// 02-cli-resources.sh copies whole, so a removed CLI file fails here and not
// first in a release build.
const FIXTURE = "tests/fixtures/bundle-required-classes.json";
const CLI_FOLDERS: Record<string, string> = {
	"Contents/Resources/commands": "yen-cli/commands",
	"Contents/Resources/lib": "yen-cli/lib",
};

interface BundlePath {
	path: string;
	type: "dir" | "file";
}

interface Entry {
	cls: string;
	kind: string;
	path: string;
	min: number;
}

function cliPaths(): BundlePath[] {
	return Object.entries(CLI_FOLDERS).flatMap(([folder, source]) => [
		{ path: folder, type: "dir" as const },
		...readdirSync(join(repoRoot, source), {
			recursive: true,
			withFileTypes: true,
		}).map((item) => ({
			path: `${folder}${join(item.parentPath, item.name).slice(join(repoRoot, source).length)}`,
			type: item.isDirectory() ? ("dir" as const) : ("file" as const),
		})),
	]);
}

// The bundle paths of each gated class, keyed by class.
function classPaths(): Map<string, BundlePath[]> {
	const fixture = JSON.parse(
		readFileSync(join(repoRoot, FIXTURE), "utf8"),
	) as Record<string, { dirs: string[]; files: string[] }>;
	const out = new Map<string, BundlePath[]>();
	for (const [cls, { dirs, files }] of Object.entries(fixture))
		out.set(cls, [
			...dirs.map((path) => ({ path, type: "dir" as const })),
			...files.map((path) => ({ path, type: "file" as const })),
		]);
	out.get("cli-resources")?.push(...cliPaths());
	return out;
}

const CLASSES = [...classPaths().keys()].sort();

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

// An entry covers a path when it names it, when the path lies in a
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

// A bundle holding every path of the gated classes, as empty files and
// folders, independent of the list.
function fixtureApp(dir: string, name: string): string {
	const app = join(dir, name, "YEN.app");
	for (const rows of classPaths().values()) {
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

describe("the required resource list", () => {
	test("every path of each gated class has a list entry", () => {
		const entries = readList();
		expect(CLASSES.length).toBe(11);
		const uncovered: string[] = [];
		for (const [cls, rows] of classPaths()) {
			expect(rows.length, `class ${cls} holds no path`).toBeGreaterThan(0);
			expect(
				entries.filter((entry) => entry.cls === cls).length,
				`class ${cls} has no entry in ${LIST_REL}`,
			).toBeGreaterThan(0);
			for (const row of rows)
				if (!entries.some((entry) => covers(entry, row)))
					uncovered.push(`${cls} ${row.path}`);
		}
		expect(uncovered, `add these paths to ${LIST_REL}`).toEqual([]);
	});

	test("every entry is well formed and names a path of its class", () => {
		const entries = readList();
		const paths = classPaths();
		expect(entries.length).toBeGreaterThan(0);
		for (const entry of entries) {
			const label = `${LIST_REL}: ${entry.cls} ${entry.kind} ${entry.path}`;
			const rows = paths.get(entry.cls) ?? [];
			expect(["file", "dir"], label).toContain(entry.kind);
			expect(entry.path.startsWith("Contents/"), label).toBe(true);
			expect(rows.find((row) => row.path === entry.path)?.type, label).toBe(
				entry.kind as "dir" | "file",
			);
			if (entry.kind === "file") {
				expect(entry.min, label).toBe(0);
				continue;
			}
			// A folder minimum is at least one file and never more than the class holds.
			expect(entry.min, label).toBeGreaterThanOrEqual(1);
			expect(entry.min, label).toBeLessThanOrEqual(
				filesUnder(rows, entry.path),
			);
		}
		const keys = entries.map((entry) => entry.path);
		expect(new Set(keys).size).toBe(keys.length);
	});

	// Xcode compiles each interface file of the host into one nib, so a deleted
	// one fails here and not first in the candidate's gates.
	test("the nibs are those of the host's interface files", () => {
		const built = spawnSync("git", ["ls-files", "-z", "*.xib"], {
			cwd: repoRoot,
			encoding: "utf8",
		})
			.stdout.split("\0")
			.filter((path) => path !== "")
			.map((path) => `Contents/Resources/${basename(path, ".xib")}.nib`)
			.sort();
		expect(built.length).toBeGreaterThan(0);
		const nibs = (paths: string[]) =>
			paths.filter((path) => path.endsWith(".nib")).sort();
		const allowed = readFileSync(
			join(repoRoot, "scripts/lib/bundle-entries.txt"),
			"utf8",
		).split("\n");
		expect(nibs(readList().map((entry) => entry.path))).toEqual(built);
		expect(nibs(allowed)).toEqual(built);
	});
});

describe("verify_bundle_required_resources", () => {
	test("passes on a bundle holding every path and counts what it checked", () => {
		withTempDir((dir) => {
			const out = runCheck(fixtureApp(dir, "complete"));
			expect(out).toContain("status=0");
			expect(out).toContain(
				`Verified required resources: ${readList().length} paths in ${CLASSES.length} classes.`,
			);
		});
	});

	test("names each path of a missing class, and no other class", () => {
		withTempDir((dir) => {
			const app = fixtureApp(dir, "missing");
			const removed: Record<string, string[]> = {
				"engine-share": ["Contents/Resources/vim", "Contents/Resources/man"],
				locales: ["Contents/Resources/locale"],
			};
			for (const path of Object.values(removed).flat())
				rmSync(join(app, path), { recursive: true });
			const out = runCheck(app);
			expect(out).toContain("status=1");
			for (const [cls, paths] of Object.entries(removed))
				for (const path of paths)
					expect(out).toMatch(
						new RegExp(`^ERROR: \\[${cls}\\] missing \\w+: ${path}`, "m"),
					);
			const named = out.match(/^ERROR: \[/gm)?.length;
			expect(out).toContain(
				`ERROR: ${named} of ${readList().length} required resource entries failed`,
			);
			expect(out).toContain(LIST_NAME);
			expect(CLASSES.filter((cls) => out.includes(`[${cls}]`))).toEqual(
				Object.keys(removed),
			);
		});
	});

	test("fails when a folder holds fewer files than its minimum", () => {
		withTempDir((dir) => {
			const app = fixtureApp(dir, "short");
			const entry = readList().find((e) => e.cls === "locales");
			expect(entry?.kind).toBe("dir");
			const mo = (classPaths().get("locales") ?? []).filter(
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

test("the fingerprint scan fails on an app bundle with no locale catalog to read", () => {
	checkMissingLocale("empty", "no .mo catalog to scan");
});

test("the fingerprint scan fails on an app bundle with no locale folder", () => {
	checkMissingLocale("missing", "no locale folder to scan");
});

function checkMissingLocale(folder: "missing" | "empty", reason: string): void {
	withTempDir((dir) => {
		const app = join(dir, "YEN.app");
		addOwnExecutables(app);
		// The scan also fails an app bundle with no text file to read.
		writeFileSync(join(app, "Contents/Info.plist"), "<plist/>");
		if (folder === "empty") {
			mkdirSync(join(app, "Contents/Resources/locale/de/LC_MESSAGES"), {
				recursive: true,
			});
		}
		const result = spawnSync(
			"bash",
			[SCANNER, "--app", app, "--gate-mode", "enforce", "--skip-codesig"],
			{ cwd: repoRoot, encoding: "utf8" },
		);
		expect(result.status, result.stdout + result.stderr).toBe(2);
		expect(result.stdout).toContain(
			`locale:missing|app:Contents/Resources/locale|${reason}`,
		);
	});
}
