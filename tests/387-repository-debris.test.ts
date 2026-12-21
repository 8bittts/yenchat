import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 keeps no upstream project files and no archived code under
// `yen-terminal/` that nothing reads. GitHub runs workflows only from the
// repository root, no submodule is registered, the engine mirror is extracted
// to `yen-terminal/ghostty/` on its own, and the 2025 Settings code was
// historical only; git history holds all of it.
// A tracked file may name a removed path only for a reason listed in ALLOWED,
// and each allowed file must still name one, so a stale entry fails.

const repoRoot = join(import.meta.dir, "..");
const self = "tests/387-repository-debris.test.ts";

const REMOVED = [
	"yen-terminal/.github",
	"yen-terminal/.agents",
	"yen-terminal/archive",
	"yen-terminal/.clang-format",
	"yen-terminal/.editorconfig",
	"yen-terminal/.envrc",
	"yen-terminal/.gitattributes",
	"yen-terminal/.gitmodules",
	"yen-terminal/.mailmap",
	"yen-terminal/.prettierignore",
];

const NEEDLES = [...REMOVED, "gui-settings-2025-12"];

const ALLOWED: Record<string, string> = {
	"scripts/rebuild/71-reconciliation.ts":
		"attributes the files of the 1.313 reference tree (`rebuild/reference.json` app.commit), which still holds them",
	".gitleaksignore":
		"fingerprints of a history commit that still holds the workflows; `gitleaks git` scans the whole history",
};

const KEPT = [
	"yen-terminal/.applescript-verified",
	"yen-terminal/.overlay-upstream-pairs.txt",
];

function git(args: string[]): string {
	return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function namingFiles(): string[] {
	const args = ["grep", "-l", "-I", "-F"];
	for (const needle of NEEDLES) args.push("-e", needle);
	args.push("--", ".", `:!${self}`);
	const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
	if (result.status !== 0 && result.status !== 1)
		throw new Error(`git grep failed: ${result.stderr}`);
	return result.stdout.split("\n").filter((line) => line.length > 0);
}

describe("repository debris under yen-terminal", () => {
	test.each(REMOVED)("%s is absent from the tree and the index", (path) => {
		expect(existsSync(join(repoRoot, path))).toBe(false);
		expect(git(["ls-files", "--", path])).toBe("");
	});

	test("no tracked file names a removed path outside the allowed records", () => {
		const unexpected = namingFiles().filter((file) => !(file in ALLOWED));
		expect(unexpected).toEqual([]);
	});

	test.each(Object.keys(ALLOWED))(
		"allowed record %s still names a removed path",
		(file) => {
			expect(namingFiles()).toContain(file);
		},
	);

	test.each(KEPT)("%s stays tracked", (path) => {
		expect(existsSync(join(repoRoot, path))).toBe(true);
		expect(git(["ls-files", "--", path]).trim()).toBe(path);
	});

	test("no submodule is registered", () => {
		expect(existsSync(join(repoRoot, ".gitmodules"))).toBe(false);
		expect(
			git(["ls-files", "-s"])
				.split("\n")
				.filter((line) => line.startsWith("160000")),
		).toEqual([]);
	});
});
