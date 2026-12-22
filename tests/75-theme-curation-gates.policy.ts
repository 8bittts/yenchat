import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();

function read(relativePath: string): string {
	return readFileSync(join(repoRoot, relativePath), "utf8");
}

function parseCuratedThemes(manifest: string): string[] {
	return manifest
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"));
}

describe("Theme curation pipeline gates", () => {
	test("curated manifest is present, bounded, and pinned defaults are included", () => {
		const manifest = read(
			"yen-terminal/customizations/theme-curated-manifest.txt",
		);
		const themes = parseCuratedThemes(manifest);

		expect(themes.length).toBeGreaterThanOrEqual(16);
		expect(themes.length).toBeLessThanOrEqual(24);
		expect(themes).toContain("YEN");
		expect(themes).toContain("Retro Terminal");
		expect(themes).toContain("CutePretzel");

		const lowered = themes.map((name) => name.toLowerCase());
		expect(new Set(lowered).size).toBe(lowered.length);
	});
});
