import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Every selected, focused, active or drop-target state YEN draws follows the
// Mac's system accent through one definition in `Helpers/YENBrandColor.swift`.
// Brand orange marks only the brand: the Dictation pill, the YEN mark and the
// token chart, the Aura default, and the YEN theme's cursor default. The window
// border, Spark and Aura take their colors from the border palette and never
// from either definition. No other color is a hex value in code, and YEN's own
// text takes its size from a role.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const inherited = join(process.cwd(), "yen-app/inherited/macos/Sources");
const definitionFile = "Helpers/YENBrandColor.swift";

function swiftFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return swiftFiles(path);
		return name.endsWith(".swift") ? [path] : [];
	});
}

const codeIn = (root: string) =>
	swiftFiles(root).map((path) => ({
		file: relative(root, path),
		code: readFileSync(path, "utf8")
			.split("\n")
			.filter((line) => {
				const trimmed = line.trim();
				return (
					!trimmed.startsWith("//") &&
					!trimmed.startsWith("*") &&
					!trimmed.startsWith("/*")
				);
			})
			.map((line) => line.replace(/\s\/\/.*$/, ""))
			.join("\n"),
	}));
const files = codeIn(sources);
const read = (file: string) => readFileSync(join(sources, file), "utf8");
const definition = read(definitionFile);

function countsOf(pattern: RegExp, among = files): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const { file, code } of among) {
		const hits = code.match(pattern)?.length ?? 0;
		if (hits > 0) counts[file] = hits;
	}
	return counts;
}

describe("one definition of the selection color", () => {
	test("YEN's own views name the system accent only in the definition", () => {
		expect(files.length).toBeGreaterThan(100);
		const systemAccent =
			/\bColor\.accentColor\b|[^\w.]\.accentColor\b|\bcontrolAccentColor\b/g;
		expect(countsOf(systemAccent)).toEqual({
			[definitionFile]: 2,
			// The border palette's parse fallback for its constant hex presets;
			// the border files stay as they are.
			"Features/Settings/SettingsPreferenceTypes.swift": 2,
		});
	});

	test("the brand color marks brand surfaces only", () => {
		expect(countsOf(/\b(?:yenBrand|overlayAccent)\b/g)).toEqual({
			// `yenBrand`, and `overlayAccent` with its value.
			[definitionFile]: 3,
			// The About window's glow behind the app icon.
			"Features/About/AboutView.swift": 1,
			// The Dictation pill's glyph and its stroke.
			"Features/Dictation/DictationOverlay.swift": 2,
			// The Aura color default.
			"Features/Settings/SettingsPreferenceTypes.swift": 1,
			// The YEN theme's cursor default in the preview and the theme reader.
			"Features/Settings/SettingsStudioPreview.swift": 1,
			"Features/Settings/ThemeInfo.swift": 1,
			// The YEN mark, the first chart tone and the weekday heat map.
			"Features/TokenUsage/TokenUsageOverview.swift": 3,
		});
		// The brand value itself is written once.
		expect(countsOf(/81\.0 \/ 255\.0|0\.318\b/g)).toEqual({
			[definitionFile]: 1,
		});
	});
});

describe("colors and text sizes come from the shared tokens", () => {
	test("only the border presets, which the user picks from, are hex colors", () => {
		const upstream = codeIn(inherited);
		expect(upstream.length).toBeGreaterThan(100);
		const hex = countsOf(/#[0-9A-Fa-f]{6}/g, [...files, ...upstream]);
		expect(Object.keys(hex)).toEqual([
			"Features/Settings/SettingsPreferenceTypes.swift",
		]);
	});

	// YEN's own views only: the inherited ones keep the sizes upstream gave them.
	test("text takes its size from a YENTypography role", () => {
		expect(files.length).toBeGreaterThan(100);
		expect(
			countsOf(/\.font\(\s*\.system\(\s*size:|ScaledSystemFont\(\s*size:/g),
		).toEqual({});
	});
});

describe("the palette's selected row has a cue that is not a color", () => {
	test("Increase Contrast or Differentiate Without Color outlines the selected row", () => {
		expect(definition).toMatch(
			/outline: increasedContrast \|\| differentiateWithoutColor \? \.selectionAccentText : nil/,
		);
		const palette = read("Features/Command Palette/CommandPalette.swift");
		expect(palette).toContain("@Environment(\\.colorSchemeContrast)");
		expect(palette).toContain(
			"@Environment(\\.accessibilityDifferentiateWithoutColor)",
		);
		expect(palette).toContain(
			"increasedContrast: colorSchemeContrast == .increased",
		);
		expect(palette).toMatch(
			/strokeBorder\(\s*isSelected\s*\? \(selection\.outline \?\? \.clear\)/,
		);
	});
});
