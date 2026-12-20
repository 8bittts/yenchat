// A candidate root whose path the release scanner reads as a home folder
// (`scripts/lib/build-paths.sh` → HOME_FOLDER_REGEX) puts that path into every
// executable as built, so 08's as-built controls fail for a reason that is
// not theirs. 86 refuses such a root before it creates one
// (`_docs/16-rebuild.md` → Candidate root).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	scannerHomeFindings,
	scannerHomePattern,
} from "../scripts/rebuild/lib/scanner-home";

const ROOT = join(import.meta.dir, "..");

function library(text: string | null): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-scanner-home-"));
	if (text !== null) {
		mkdirSync(join(dir, "scripts/lib"), { recursive: true });
		writeFileSync(join(dir, "scripts/lib/build-paths.sh"), text);
	}
	return dir;
}

describe("the release scanner's home-folder pattern", () => {
	test("is read from the library, as the library's own shell sets it", () => {
		const shell = spawnSync(
			"/bin/bash",
			[
				"-c",
				'source ./scripts/lib/build-paths.sh && printf "%s" "$HOME_FOLDER_REGEX"',
			],
			{ cwd: ROOT, encoding: "utf8" },
		);
		expect(shell.status).toBe(0);
		expect(shell.stdout.length).toBeGreaterThan(0);
		expect(scannerHomePattern(ROOT)).toBe(shell.stdout);
	});

	test("a root the scanner reads as a home folder is refused", () => {
		const pattern = scannerHomePattern(ROOT);
		for (const root of [
			"/Users/Shared/yen-rebuild-roots/loop/root-c",
			"/Users/dev/work/root-c",
		]) {
			const findings = scannerHomeFindings([root], pattern);
			expect(findings).toHaveLength(1);
			expect(findings[0]).toContain(root);
			expect(findings[0]).toContain(
				"matches the release scanner's home-folder pattern",
			);
		}
	});

	test("a root outside the home folders passes", () => {
		const pattern = scannerHomePattern(ROOT);
		expect(
			scannerHomeFindings(
				["/private/var/tmp/yen-loop/root-c", "/Volumes/Build/root-c"],
				pattern,
			),
		).toEqual([]);
	});

	test("each path given is judged: a link and its target both count", () => {
		const pattern = scannerHomePattern(ROOT);
		expect(
			scannerHomeFindings(
				["/private/var/tmp/yen-loop/root-c", "/Users/Shared/root-c"],
				pattern,
			),
		).toHaveLength(1);
	});

	test("the pattern is read, not copied: another library pattern moves the verdict", () => {
		const dir = library(
			"#!/usr/bin/env bash\nHOME_FOLDER_REGEX='/private/var/tmp/[^/]'\n",
		);
		const pattern = scannerHomePattern(dir);
		expect(pattern).toBe("/private/var/tmp/[^/]");
		expect(
			scannerHomeFindings(["/private/var/tmp/yen-loop/root-c"], pattern),
		).toHaveLength(1);
		expect(scannerHomeFindings(["/Users/Shared/root-c"], pattern)).toEqual([]);
	});

	test("a missing library or not exactly one assignment fails closed", () => {
		expect(() => scannerHomePattern(library(null))).toThrow(
			"scripts/lib/build-paths.sh",
		);
		expect(() => scannerHomePattern(library("#!/usr/bin/env bash\n"))).toThrow(
			"HOME_FOLDER_REGEX",
		);
		expect(() =>
			scannerHomePattern(
				library("HOME_FOLDER_REGEX='/Users/[^/]'\nHOME_FOLDER_REGEX='/x'\n"),
			),
		).toThrow("HOME_FOLDER_REGEX");
		expect(() => scannerHomePattern(library("HOME_FOLDER_REGEX=''\n"))).toThrow(
			"HOME_FOLDER_REGEX",
		);
	});

	test("a pattern grep cannot read fails closed", () => {
		expect(() => scannerHomeFindings(["/private/var/tmp/x"], "[")).toThrow(
			"grep",
		);
	});
});

describe("86 refuses such a root", () => {
	test("before it creates one, with the pattern read from this checkout", () => {
		const text = readFileSync(
			join(ROOT, "scripts/rebuild/86-candidate-root.ts"),
			"utf8",
		);
		const prepare =
			/\nfunction prepare\(\)[^\n]*\{\n([\s\S]*?)\n\}\n/.exec(text)?.[1] ?? "";
		const check = prepare.indexOf("scannerHomeFindings(");
		expect(check).toBeGreaterThan(-1);
		expect(prepare).toContain("scannerHomePattern(REPO_ROOT)");
		expect(check).toBeLessThan(prepare.indexOf("createRoot("));
	});
});
