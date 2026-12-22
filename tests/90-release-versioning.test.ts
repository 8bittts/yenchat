import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getVersionFilename,
	isValidReleaseVersion,
} from "../lib/version-format";

const repoRoot = process.cwd();

function runBash(script: string) {
	return spawnSync("bash", ["-lc", script], {
		cwd: repoRoot,
		encoding: "utf8",
	});
}

describe("release version helpers", () => {
	test("a version.json without the key, or without JSON, fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-version-json-"));
		const file = join(dir, "version.json");
		const read = (text: string, key: string) => {
			writeFileSync(file, text);
			return runBash(
				`source scripts/lib/version-utils.sh; get_version_json_string "${file}" ${key}`,
			);
		};
		try {
			const good = read(
				'{ "version": "1.001", "notes": "A \\"B\\" c" }',
				"notes",
			);
			expect([good.status, good.stdout]).toEqual([0, 'A "B" c\n']);
			for (const text of ['{ "version": "1.001" }', '{ "notes": null }', "{"]) {
				const bad = read(text, "notes");
				expect(bad.status, text).not.toBe(0);
				expect(bad.stdout, text).toBe("");
				expect(bad.stderr, text).toContain("notes");
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("derive monotonic build numbers, filenames, and semver across 0.999 -> 1.000 -> 1.001", () => {
		const result = runBash(`
			source scripts/lib/version-utils.sh
			printf '%s\n' \
				"$(get_version_int 0.999)" \
				"$(get_version_int 1.000)" \
				"$(get_version_int 1.001)" \
				"$(get_version_filename 0.999)" \
				"$(get_version_filename 1.000)" \
				"$(get_version_filename 1.001)" \
				"$(get_version_semver 0.999)" \
				"$(get_version_semver 1.000)" \
				"$(get_version_semver 1.001)"
		`);

		expect(result.status).toBe(0);
		expect(result.stdout.trim().split("\n")).toEqual([
			"999",
			"1000",
			"1001",
			"0999",
			"1000",
			"1001",
			"0.999.0",
			"1.0.0",
			"1.0.1",
		]);
	});

	test("TypeScript filename helper matches the shell helper across release boundaries", () => {
		const versions = [
			"0.001",
			"0.999",
			"1.000",
			"1.001",
			"1.999",
			"2.000",
			"10.001",
		];
		const result = runBash(`
			source scripts/lib/version-utils.sh
			for version in ${versions.join(" ")}; do
				get_version_filename "$version"
			done
		`);

		expect(result.status).toBe(0);
		expect(result.stdout.trim().split("\n")).toEqual(
			versions.map((version) => getVersionFilename(version)),
		);
	});

	test("shell helper stays valid when grep is aliased elsewhere", () => {
		const result = runBash(`
			shopt -s expand_aliases
			alias grep='rg'
			source scripts/lib/version-utils.sh
			printf '%s\n' \
				"$(get_version_filename 1.001)" \
				"$(get_dmg_filename 1.001)"
		`);

		expect(result.status).toBe(0);
		expect(result.stdout.trim().split("\n")).toEqual(["1001", "yen-1001.dmg"]);
	});

	test("rejects unpadded display versions that would confuse the release workflow", () => {
		const result = runBash(`
			source scripts/lib/version-utils.sh
			is_valid_release_version 1.0
		`);

		expect(result.status).toBe(1);
		expect(isValidReleaseVersion("1.0")).toBeFalse();
		expect(() => getVersionFilename("1.0")).toThrow(
			"Invalid release version: 1.0",
		);
	});
});
