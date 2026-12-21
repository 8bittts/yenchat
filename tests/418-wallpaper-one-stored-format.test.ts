import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Under the 2.000 reset rule the wallpaper store keeps one stored format.
// It reads a saved record only when every key is one it writes, ignores any
// other record without an error, and carries no schema version and no
// migration step. A Bun scan cannot run the decoder, so WallpaperStateTests
// proves the load natively; this file checks the source and that suite.

const repoRoot = process.cwd();
const macos = "yen-terminal/overlays/macos";

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

const store = () =>
	read(
		`${macos}/Sources/Features/MovingWallpaper/WallpaperPersistenceStore.swift`,
	);

describe("the wallpaper store keeps one stored format", () => {
	test("no schema version, migration step or earlier format remains", () => {
		const text = store();
		for (const gone of [
			"schemaVersion",
			"SchemaVersion",
			"runMigrationsIfNeeded",
			"migration",
			"youtubeURL",
			"v1",
			"v2",
			"v3",
			"older build",
		])
			expect(text.includes(gone), gone).toBe(false);
	});

	test("the decoder accepts only the keys the store writes", () => {
		const text = store();
		const keys = text.match(/static let keys: Set<String> = \[([^\]]+)\]/);
		expect(keys, "one list of the stored keys").not.toBeNull();
		const listed = Array.from(
			(keys?.[1] ?? "").matchAll(/"(\w+)"/g),
			(m) => m[1],
		);
		const written = Array.from(
			text
				.slice(
					text.indexOf("func plistObject()"),
					text.indexOf("struct WallpaperPersistedState"),
				)
				.matchAll(/record\["(\w+)"\]|"(\w+)": /g),
			(m) => m[1] ?? m[2],
		);
		expect(new Set(written)).toEqual(new Set(listed));
		const decoder = text.slice(
			text.indexOf("init?(plistObject: [String: Any])"),
			text.indexOf("func plistObject()"),
		);
		expect(decoder).toContain("Set(plistObject.keys).isSubset(of: Self.keys)");
	});

	test("the native suite proves the load and stays in the smoke lane", () => {
		const tests = read(
			`${macos}/Tests/MovingWallpaper/WallpaperStateTests.swift`,
		);
		for (const name of [
			"aRecordWithAKeyTheStoreDoesNotWriteLoadsAsNoWallpaper",
			"aStoredValueOfAnotherTypeLoadsAsTheDefault",
			"loadingWritesNothing",
		])
			expect(tests, name).toContain(`func ${name}(`);
		expect(read("scripts/native/01-macos-smoke.sh")).toContain(
			"-only-testing:YENTests/WallpaperStateTests",
		);
	});
});
