import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getVersionFilename,
	isValidReleaseVersion,
} from "../lib/version-format";

function runHelper(script: string, ...args: string[]) {
	return spawnSync(
		"/bin/bash",
		[
			"-c",
			`source "$0" || exit 99\n${script}`,
			join(import.meta.dir, "../scripts/lib/version-utils.sh"),
			...args,
		],
		{ encoding: "utf8" },
	);
}

describe("release version helpers", () => {
	test("a version.json without the key, or without JSON, fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-version-json-"));
		const file = join(dir, "version.json");
		const read = (text: string) => {
			writeFileSync(file, text);
			return runHelper('get_version_json_string "$1" notes', file);
		};
		try {
			const good = read('{ "version": "1.001", "notes": "A \\"B\\" c" }');
			expect([good.status, good.stdout]).toEqual([0, 'A "B" c\n']);
			for (const text of ['{ "version": "1.001" }', '{ "notes": null }', "{"]) {
				const bad = read(text);
				expect(bad.status, text).not.toBe(0);
				expect(bad.stdout, text).toBe("");
				expect(bad.stderr, text).toContain("notes");
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the shell and the website derive the same build number and file name from a version", () => {
		const versions = {
			"0.001": "1 0.1.0 yen-0001.dmg",
			"0.999": "999 0.999.0 yen-0999.dmg",
			"1.000": "1000 1.0.0 yen-1000.dmg",
			"1.001": "1001 1.0.1 yen-1001.dmg",
			"2.000": "2000 2.0.0 yen-2000.dmg",
			"10.001": "10001 10.0.1 yen-10001.dmg",
		};
		const names = Object.keys(versions);
		const shell = runHelper(
			'for v; do echo "$(get_version_int "$v") $(get_version_semver "$v") $(get_dmg_filename "$v")"; done',
			...names,
		);
		expect(shell.stdout.trim().split("\n")).toEqual(Object.values(versions));
		expect(names.map((name) => `yen-${getVersionFilename(name)}.dmg`)).toEqual(
			Object.values(versions).map((line) => line.split(" ")[2] ?? ""),
		);
	});

	test("both refuse a version that is not X.XXX", () => {
		for (const version of ["1.0", "1.0000", "01.000", "v1.000", "1.000b", ""]) {
			const shell = runHelper('get_dmg_filename "$1"', version);
			expect(shell.status, version).toBe(1);
			expect(shell.stdout, version).toBe("");
			expect(isValidReleaseVersion(version), version).toBeFalse();
			expect(() => getVersionFilename(version), version).toThrow(
				"Invalid release version",
			);
		}
	});
});
