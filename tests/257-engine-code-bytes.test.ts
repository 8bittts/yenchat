import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeFindings } from "../scripts/rebuild/lib/candidate-root-check";
import {
	archiveMembers,
	codeDifferences,
} from "../scripts/rebuild/lib/engine-code";

// A rebuilt engine library holds the declared library's code
// (_docs/16-rebuild.md → Candidate root): every section outside the debug
// information is compared byte for byte, member by member. The libraries here
// are compiled from C in two folders, so their debug paths differ as the
// paths of two engine builds do.

const temp = mkdtempSync(join(tmpdir(), "yen-engine-code-"));
afterAll(() => rmSync(temp, { force: true, recursive: true }));

function must(command: string, args: string[], cwd: string): void {
	const r = spawnSync(command, args, { cwd, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`${command}: ${r.stderr}`);
}

let built = 0;
/** A static library of `sources`, one member each, compiled with debug information in its own folder. */
function library(sources: Record<string, string>): string {
	const dir = join(temp, `root-${built++}-${"x".repeat(built * 9)}`);
	mkdirSync(dir);
	const objects: string[] = [];
	for (const [name, text] of Object.entries(sources)) {
		writeFileSync(join(dir, `${name}.c`), text);
		must(
			"/usr/bin/clang",
			["-arch", "arm64", "-g", "-O1", "-c", join(dir, `${name}.c`)],
			dir,
		);
		objects.push(`${name}.o`);
	}
	must("/usr/bin/ar", ["-rcs", "lib.a", ...objects], dir);
	return join(dir, "lib.a");
}

const ONE = {
	a: "int other(int); int f(int x) { return other(x) + 3; }",
	a_member_with_a_long_name: 'const char *g(void) { return "text"; }',
};

describe("the sections of two builds of one library", () => {
	const declared = library(ONE);

	test("are equal outside the debug information, in every member", () => {
		const diff = codeDifferences(declared, library(ONE));
		expect(diff).toEqual({
			bytes: diff.bytes,
			differing: {},
			members: 2,
			members_only_one_side: 0,
		});
		expect(diff.bytes).toBeGreaterThan(0);
		expect(codeFindings(diff)).toEqual([]);
	});

	test("differ when one instruction changes and every size stays", () => {
		const other = library({ ...ONE, a: ONE.a.replace("+ 3", "+ 4") });
		const diff = codeDifferences(declared, other);
		expect(diff.differing).toEqual({ "__TEXT,__text": ["a.o"] });
		expect(codeFindings(diff)).toEqual([
			"the rebuilt engine library holds other bytes in __TEXT,__text: a.o",
		]);
	});

	test("differ when one string changes and every size stays", () => {
		const other = library({
			...ONE,
			a_member_with_a_long_name: 'const char *g(void) { return "tent"; }',
		});
		expect(codeDifferences(declared, other).differing).toEqual({
			"__TEXT,__cstring": ["a_member_with_a_long_name.o"],
		});
	});

	test("differ when a call goes to another function", () => {
		const other = library({
			...ONE,
			a: "int othex(int); int f(int x) { return othex(x) + 3; }",
		});
		expect(codeDifferences(declared, other).differing).toEqual({
			relocations: ["a.o"],
		});
	});

	test("a member that one library lacks is a finding", () => {
		const diff = codeDifferences(declared, library({ a: ONE.a }));
		expect(diff.members_only_one_side).toBe(1);
		expect(codeFindings(diff).join()).toContain("not hold the same members");
	});
});

describe("a library that cannot be read", () => {
	test("is refused: no archive, no member, no object file", () => {
		const bad = join(temp, "bad.a");
		writeFileSync(bad, "text");
		expect(() => archiveMembers(bad)).toThrow("not a static library");
		writeFileSync(bad, "!<arch>\n");
		expect(() => archiveMembers(bad)).toThrow("no member");
		expect(existsSync(bad)).toBe(true);
	});

	test("a record that compared no byte is a finding", () => {
		const empty = {
			bytes: 0,
			differing: {},
			members: 0,
			members_only_one_side: 0,
		};
		expect(codeFindings(empty)).toEqual([
			"the receipt compared no code of the rebuilt engine library",
		]);
	});
});
