import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 keeps no direct-backend prototype: the `yen-vt` Swift package,
// the `yen-direct` app on it, and the scripts, tests, records and row sets
// that existed only to build, run or judge them. The shipped app is the
// tracked host on the pinned engine, and git history keeps the prototype.
// The engine's own `libghostty-vt` library keeps its branded name `yen-vt`,
// so this test names its paths, not the word.

const repoRoot = join(import.meta.dir, "..");
const self = "tests/405-direct-backend-prototype-removal.test.ts";

const REMOVED_DIRS = [
	"yen-vt",
	"yen-direct",
	"rebuild/vt-direct",
	"rebuild/vt-pane",
	"rebuild/vt-update",
];

const REMOVED_FILES = [
	"scripts/rebuild/77-vt-update-rehearsal.ts",
	"scripts/rebuild/78-direct-app.ts",
	"scripts/rebuild/79-direct-guest.ts",
	"scripts/rebuild/93-vt-pane-run.ts",
	"scripts/rebuild/94-vt-effect-decisions.ts",
	"scripts/rebuild/95-vt-pane-ledger.ts",
	"scripts/rebuild/97-phase4-exit.ts",
	"scripts/rebuild/lib/app-replies-direct.ts",
	"scripts/rebuild/lib/direct-app-guest.ts",
	"scripts/rebuild/lib/direct-app.ts",
	"scripts/rebuild/lib/direct-backend-plan.ts",
	"scripts/rebuild/lib/phase4-exit-fresh.ts",
	"scripts/rebuild/lib/phase4-exit-inputs.ts",
	"scripts/rebuild/lib/phase4-exit-rows.ts",
	"scripts/rebuild/lib/phase4-exit.ts",
	"scripts/rebuild/lib/vt-pane-effects.ts",
	"scripts/rebuild/lib/vt-pane-ledger.ts",
	"scripts/rebuild/lib/vt-pane-run.ts",
	"scripts/rebuild/lib/vt-update-headers.ts",
	"scripts/rebuild/lib/vt-update-record.ts",
	"scripts/rebuild/lib/vt-update-run.ts",
	"scripts/rebuild/lib/vt-update-suite.ts",
	"tests/217-rebuild-vt-pane.test.ts",
	"tests/230-rebuild-vt-update.test.ts",
	"tests/233-rebuild-direct-app-build.test.ts",
	"tests/234-rebuild-direct-app-guest.test.ts",
	"tests/239-rebuild-phase4-exit.test.ts",
	"rebuild/exit/phase4.json",
	"rebuild/vt-replies/direct.json",
	"rebuild/rows/phase4-exit.jsonl",
	"rebuild/rows/vt-direct-app.jsonl",
	"rebuild/rows/vt-effect-decisions.jsonl",
	"rebuild/rows/vt-pane-wiring.jsonl",
	"rebuild/rows/vt-update.jsonl",
];

const REMOVED_SETS = [
	"phase4-exit",
	"vt-direct-app",
	"vt-effect-decisions",
	"vt-pane-wiring",
	"vt-update",
];

/** A removed script by its file name or its import specifier, wherever it is cited. */
function scriptNeedles(path: string): string[] {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const stem = name.replace(/\.ts$/, "");
	return [name, `/${stem}"`];
}

const FIXED_NEEDLES = [
	...REMOVED_DIRS.filter((d) => d.startsWith("rebuild/")).map((d) => `${d}/`),
	...REMOVED_FILES,
	...REMOVED_FILES.filter((p) => p.startsWith("scripts/")).flatMap(
		scriptNeedles,
	),
];

/** `yen-vt/` or `yen-direct/` as a path; `libyen-vt.a` and `yen-vt-config` are the engine library. */
const FOLDER_PATH = "(^|[^A-Za-z0-9_.-])(yen-vt|yen-direct)/";

/**
 * Files that may still name a removed path, and why. Each must still name
 * one, so a stale entry fails.
 */
const ALLOWED: Record<string, string> = {
	".gitleaksignore":
		"a fingerprint of a history commit that still holds phase4-exit-rows.ts; `gitleaks git` scans the whole history",
};

/** Each engine-library file and the branded `yen-vt` name it must keep. */
const ENGINE_LIBRARY: [string, string][] = [
	["scripts/lib/ghostty-paths.sh", "ghostty/dist/cmake/yen-vt-config.cmake.in"],
	["scripts/lib/normalize-overlay-buildzig.py", '"libyen-vt.a"'],
	["scripts/lib/overlay-phases/02-renames.sh", "yen-vt-config.cmake.in"],
	["scripts/48-vendor-zmx.sh", '.module("yen-vt")'],
	["rebuild/zmx/release-module-name.patch", 'd.module("yen-vt")'],
	["yen-terminal/overlays/build.zig", '.@"yen-vt-h"'],
	["scripts/rebuild/65-zmx-trace.ts", 'branded_module: "yen-vt"'],
];

function git(args: string[]): string {
	return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function grepFiles(args: string[]): string[] {
	const result = spawnSync(
		"git",
		[
			"grep",
			"-l",
			"-I",
			...args,
			"--",
			".",
			`:(exclude)${self}`,
			":(exclude)_docs",
		],
		{ cwd: repoRoot, encoding: "utf8" },
	);
	if (result.status !== 0 && result.status !== 1)
		throw new Error(`git grep failed: ${result.stderr}`);
	return result.stdout.split("\n").filter((line) => line.length > 0);
}

function namingFiles(): string[] {
	const fixed = FIXED_NEEDLES.flatMap((n) => ["-e", n]);
	const files = new Set([
		...grepFiles(["-F", ...fixed]),
		...grepFiles(["-E", "-e", FOLDER_PATH]),
		...grepFiles(["-w", "-e", "YenVT", "-e", "YenDirect", "-e", "YenVTPTY"]),
	]);
	return [...files].sort();
}

describe("direct-backend prototype removal", () => {
	test.each(REMOVED_DIRS)("%s is absent from the tree and the index", (dir) => {
		expect(existsSync(join(repoRoot, dir))).toBe(false);
		expect(git(["ls-files", "--", dir])).toBe("");
	});

	test.each(REMOVED_FILES)(
		"%s is absent from the tree and the index",
		(path) => {
			expect(existsSync(join(repoRoot, path))).toBe(false);
			expect(git(["ls-files", "--", path])).toBe("");
		},
	);

	test("no tracked file outside the docs names a removed path, script or module", () => {
		const unexpected = namingFiles().filter((f) => !(f in ALLOWED));
		expect(unexpected).toEqual([]);
	});

	test("each allowed file still names a removed path", () => {
		const naming = new Set(namingFiles());
		for (const file of Object.keys(ALLOWED))
			expect(naming.has(file), file).toBe(true);
	});

	test("no package.json script runs a file that is not in the tree", () => {
		const pkg = JSON.parse(
			readFileSync(join(repoRoot, "package.json"), "utf8"),
		) as {
			scripts: Record<string, string>;
		};
		const missing: string[] = [];
		for (const [name, command] of Object.entries(pkg.scripts))
			for (const m of command.matchAll(
				/(?:^|[\s=])((?:\.\/)?(?:scripts|tests)\/[^\s;&|"']+)/g,
			)) {
				const path = (m[1] ?? "").replace(/^\.\//, "");
				if (!existsSync(join(repoRoot, path))) missing.push(`${name}: ${path}`);
			}
		expect(missing).toEqual([]);
	});

	test("the registry lists none of the removed row sets", () => {
		const registry = JSON.parse(
			readFileSync(join(repoRoot, "rebuild/sets.json"), "utf8"),
		) as { sets: { name: string; file: string }[] };
		const names = registry.sets.map((s) => s.name);
		for (const set of REMOVED_SETS) expect(names).not.toContain(set);
		expect(registry.sets.length).toBeGreaterThan(50);
	});

	test("the app-reply comparison has no direct side", () => {
		const registry = JSON.parse(
			readFileSync(join(repoRoot, "rebuild/sets.json"), "utf8"),
		) as { sets: { name: string; fields: string[]; description: string }[] };
		const set = registry.sets.find((s) => s.name === "app-query-replies");
		expect(set).toBeDefined();
		expect(set?.fields).not.toContain("reply_direct");
		expect(set?.description).not.toMatch(/direct/);
		const rows = readFileSync(
			join(repoRoot, "rebuild/rows/app-query-replies.jsonl"),
			"utf8",
		)
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(rows.length).toBe(27);
		for (const row of rows) expect(row).not.toHaveProperty("reply_direct");
	});

	test("the VT core replay reads its release pin from the reference record", () => {
		const reference = JSON.parse(
			readFileSync(join(repoRoot, "rebuild/reference.json"), "utf8"),
		) as { libghostty_vt: { version: string; sha256sums_sha256: string } };
		const record = JSON.parse(
			readFileSync(join(repoRoot, "rebuild/replay/run.json"), "utf8"),
		) as { candidate: Record<string, string> };
		const bindings = [
			readFileSync(
				join(repoRoot, "scripts/rebuild/lib/replay-bindings.ts"),
				"utf8",
			),
			readFileSync(
				join(repoRoot, "scripts/rebuild/lib/replay-build.ts"),
				"utf8",
			),
		].join("\n");
		expect(bindings).toContain("rebuild/reference.json");
		expect(record.candidate.header_version).toBe(
			reference.libghostty_vt.version,
		);
		expect(record.candidate.sha256sums_sha256).toBe(
			reference.libghostty_vt.sha256sums_sha256,
		);
	});

	test.each(ENGINE_LIBRARY)(
		"%s keeps the engine library's branded name",
		(path, text) => {
			expect(readFileSync(join(repoRoot, path), "utf8")).toContain(text);
		},
	);
});
