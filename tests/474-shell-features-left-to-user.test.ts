import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The engine leaves the prompt's cursor alone unless the user's config asks for
// `cursor` (tests/457), so Settings has no reason to write
// `shell-integration-features`. A save leaves that line as the user wrote it,
// an explicit `cursor` included. Each line of the key replaces the one before
// it, so a save that dropped the second of 2 lines would change the prompt: a
// key that Settings does not write keeps every line. Nothing here compiles, so
// this reads the sources; the native tests named below prove the behavior.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const read = (path: string) => readFileSync(join(macos, path), "utf8");

describe("shell-integration-features", () => {
	test("is named by no app source", () => {
		const sources = join(macos, "Sources");
		const files = [...new Glob("**/*.swift").scanSync(sources)].sort();
		expect(files.length).toBeGreaterThan(100);
		expect(
			files.filter((path) =>
				/shell-integration-features|shellIntegrationFeatures|no-cursor/i.test(
					read(`Sources/${path}`),
				),
			),
		).toEqual([]);
	});

	test("a save drops a later line only of a key that Settings writes", () => {
		const document = read(
			"Sources/Features/Settings/ManagedConfigDocument.swift",
		);
		const merge = document.slice(document.indexOf("func merged("));
		expect(merge).toContain(
			"if writtenKeys.contains(key) && managedKeys.contains(key) && !Self.repeatableKeys.contains(key) { continue }",
		);
		expect(merge).toContain("let managedKeys = Set(settings.map(\\.key))");
	});

	test("native tests cover the save and the merge", () => {
		const native = read("Tests/Settings/SettingsConfigMergeTests.swift");
		expect(native).toContain(
			"func aSaveLeavesTheUsersShellIntegrationFeaturesAlone()",
		);
		expect(native).toContain(
			"func managedDocumentKeepsEveryLineOfAKeyItDoesNotWrite()",
		);
	});
});
