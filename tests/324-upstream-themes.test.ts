import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	engineCommitOf,
	readUpstreamRecord,
	recordFindings,
	THEME_PACKAGE,
	themePin,
	UPSTREAM_THEMES_RECORD,
	upstreamRecord,
	upstreamThemes,
} from "../scripts/rebuild/116-upstream-themes";

// The upstream theme files at the engine pin (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, the `117-theme-set.ts` paragraph): the generator reads the mirror's fetched theme package, which
// the engine's build.zig.zon pins by hash, and fails closed when the mirror,
// the pin or the package is absent or empty.

const ROOT = join(import.meta.dir, "..");
const HASH = "N-V-__8AAFUCCQBGdtWZXuZGHrEG2msdvZpadw2u4ZHhcADE";
const ZON = `.{
    .dependencies = .{
        .other = .{ .url = "https://example.invalid/other.tgz", .hash = "N-V-__8AAOther" },
        .iterm2_themes = .{
            .url = "https://example.invalid/themes.tgz",
            .hash = "${HASH}",
            .lazy = true,
        },
    },
}
`;
const VENDOR = `Version: ${"a".repeat(40)}\nCommit: ${"b".repeat(40)}\n`;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A mirror with the zon file and, unless `files` is null, the package folder holding `files`. */
function mirror(files: Record<string, string> | null, zon = ZON): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-324-"));
	writeFileSync(join(dir, "build.zig.zon"), zon);
	if (files !== null) {
		const pkg = join(dir, "zig-pkg", HASH);
		mkdirSync(pkg, { recursive: true });
		for (const [name, text] of Object.entries(files))
			writeFileSync(join(pkg, name), text);
	}
	return dir;
}

describe("the pin of the theme package", () => {
	test("reads the url and hash of the iterm2_themes dependency only", () => {
		expect(themePin(ZON)).toEqual({
			name: THEME_PACKAGE,
			url: "https://example.invalid/themes.tgz",
			hash: HASH,
		});
	});

	test("throws when the zon file has no theme dependency", () => {
		expect(() => themePin(ZON.replace("iterm2_themes", "other2"))).toThrow(
			"no iterm2_themes",
		);
	});

	test("reads the engine commit from the vendor info", () => {
		expect(engineCommitOf(VENDOR)).toBe("b".repeat(40));
		expect(() => engineCommitOf("Version: x\n")).toThrow("no engine commit");
	});
});

describe("the upstream theme files", () => {
	test("lists every file of the pinned package by name, digest and size, in byte order", () => {
		const dir = mirror({ b: "two\n", "A x": "one\n", é: "three" });
		const out = upstreamThemes(dir);
		expect(out.package.hash).toBe(HASH);
		expect(out.files.map((f) => f.name)).toEqual(["A x", "b", "é"]);
		expect(out.files[0]).toEqual({
			name: "A x",
			sha256: sha("one\n"),
			size: 4,
		});
	});

	test("fails closed when the mirror is absent", () => {
		expect(() => upstreamThemes(join(tmpdir(), "yen-324-absent"))).toThrow(
			"no engine mirror",
		);
	});

	test("fails closed when the pinned package folder is absent", () => {
		expect(() => upstreamThemes(mirror(null))).toThrow("no theme package");
	});

	test("fails closed when the pinned package folder is empty", () => {
		expect(() => upstreamThemes(mirror({}))).toThrow("holds no theme file");
	});

	test("fails closed when the package holds a folder", () => {
		const dir = mirror({ a: "x" });
		mkdirSync(join(dir, "zig-pkg", HASH, "sub"));
		expect(() => upstreamThemes(dir)).toThrow("is not a file");
	});
});

describe("the check of the committed record", () => {
	test("holds when the record is what the mirror gives", () => {
		const dir = mirror({ a: "x" });
		const record = upstreamRecord(dir, VENDOR);
		expect(recordFindings(dir, VENDOR, record)).toEqual([]);
	});

	test("finds a stale record when one digest differs", () => {
		const dir = mirror({ a: "x" });
		const record = upstreamRecord(dir, VENDOR);
		const stale = {
			...record,
			files: record.files.map((f) => ({ ...f, sha256: "0".repeat(64) })),
		};
		expect(recordFindings(dir, VENDOR, stale)).toEqual([
			`${UPSTREAM_THEMES_RECORD} is stale: run bun scripts/rebuild/116-upstream-themes.ts --mirror <engine mirror>`,
		]);
	});

	test("finds the absent mirror instead of passing", () => {
		const record = upstreamRecord(mirror({ a: "x" }), VENDOR);
		const out = recordFindings(
			join(tmpdir(), "yen-324-absent"),
			VENDOR,
			record,
		);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("no engine mirror");
	});

	test("finds an empty package instead of passing", () => {
		const record = upstreamRecord(mirror({ a: "x" }), VENDOR);
		const out = recordFindings(mirror({}), VENDOR, record);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("holds no theme file");
	});
});

describe("the committed record", () => {
	const record = readUpstreamRecord(ROOT);

	test("lives beside the upstream VT record, outside the tracked host folder that tests/212 reserves", () => {
		expect(UPSTREAM_THEMES_RECORD).toBe("rebuild/upstream-themes.json");
	});

	test("pins the engine commit of the vendor info and the generator", () => {
		expect(record.engine_commit).toBe(
			engineCommitOf(
				readFileSync(join(ROOT, "yen-terminal/VENDOR_INFO.txt"), "utf8"),
			),
		);
		expect(record.generator).toBe("scripts/rebuild/116-upstream-themes.ts");
		expect(record.package.name).toBe(THEME_PACKAGE);
	});

	test("lists 1,243 upstream theme files, each named once, in byte order", () => {
		const names = record.files.map((f) => f.name);
		expect(names).toHaveLength(1243);
		expect(new Set(names).size).toBe(names.length);
		const sorted = [...names].sort((a, b) =>
			Buffer.compare(Buffer.from(a), Buffer.from(b)),
		);
		expect(names).toEqual(sorted);
		for (const f of record.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
	});
});
