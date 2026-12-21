import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Every selected, focused, active or drop-target state YEN draws follows the
// Mac's system accent through one definition in `Helpers/YENBrandColor.swift`.
// Brand orange marks only the brand: the Dictation pill, the YEN mark and the
// token chart, the Aura default, and the YEN theme's cursor default. The window
// border, Spark and Aura take their colors from the border palette and never
// from either definition.

const sources = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const definitionFile = "Helpers/YENBrandColor.swift";

function swiftFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return swiftFiles(path);
		return name.endsWith(".swift") ? [path] : [];
	});
}

const files = swiftFiles(sources).map((path) => ({
	file: relative(sources, path),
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
const read = (file: string) => readFileSync(join(sources, file), "utf8");
const definition = read(definitionFile);

function countsOf(pattern: RegExp): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const { file, code } of files) {
		const hits = code.match(pattern)?.length ?? 0;
		if (hits > 0) counts[file] = hits;
	}
	return counts;
}

describe("one definition of the selection color", () => {
	test("the shared definition is the system accent", () => {
		expect(files.length).toBeGreaterThan(100);
		expect(definition).toContain(
			"static var selectionAccent: Color { .accentColor }",
		);
		expect(definition).toContain(
			"static var selectionAccent: NSColor { .controlAccentColor }",
		);
		expect(definition).toContain("static let selectionAccentText = NSColor(");
		expect(definition).toContain("static let selectionAccentFill = NSColor(");
		expect(definition).toContain("Color(nsColor: .selectionAccentText)");
	});

	test("the brand-orange selection fill is gone", () => {
		for (const name of ["overlayAccentFill", "overlayAccentOnFill"]) {
			expect(countsOf(new RegExp(`\\b${name}\\b`, "g")), name).toEqual({});
		}
	});

	test("the system accent is named only in the definition", () => {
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

describe("every selection site uses the shared definition", () => {
	// [file, class, code that must be there]
	const sites: [string, string, string][] = [
		[
			"Features/Command Palette/CommandPalette.swift",
			"selected row",
			"OverlayAccentSelection.style(",
		],
		[
			"Features/Command Palette/CommandPalette.swift",
			"selected row",
			"? selection.fill",
		],
		[
			"Features/Command Palette/CommandPalette.swift",
			"emphasis icon",
			"option.emphasis ? Color.selectionAccent : .secondary",
		],
		[
			"Features/Command Palette/CommandPalette.swift",
			"badge fill",
			"Capsule().fill(Color.selectionAccent.opacity(0.15))",
		],
		[
			"Features/Command Palette/CommandPalette.swift",
			"badge text",
			".foregroundStyle(Color.selectionAccentText)",
		],
		[
			"Features/Settings/SettingsSegmentedControl.swift",
			"selected segment",
			"control.selectedSegmentBezelColor = .selectionAccentFill",
		],
		[
			"Features/Settings/SettingsStudioPreview.swift",
			"theme swatch ring",
			"isSelected ? Color.selectionAccent : Color.clear",
		],
		[
			"Features/Splits/TerminalSplitTreeView.swift",
			"split drop zone",
			"let overlayColor = Color.selectionAccent.opacity(0.3)",
		],
		[
			"Features/Splits/TerminalSplitTreeView.swift",
			"split label rename ring",
			"accentColor: Color.selectionAccent,",
		],
		[
			"Features/TabSidebar/TabSidebarView.swift",
			"sidebar rename ring",
			"accentColor: Color.selectionAccent)",
		],
		[
			"Features/TabSidebar/TabSidebarView.swift",
			"pinned sidebar button",
			"== .persistent ? Color.selectionAccent : .secondary",
		],
		[
			"Features/TabSidebar/TabSidebarDataSource.swift",
			"running status text",
			"return Color.selectionAccentText",
		],
		[
			"Features/TokenUsage/TokenUsageOverview.swift",
			"hovered dashboard link",
			"Color.selectionAccentText",
		],
	];

	for (const [file, role, code] of sites) {
		test(`${role} in ${file}`, () => {
			expect(read(file)).toContain(code);
		});
	}

	test("the token panel keeps no link tone of its own", () => {
		expect(read("Features/TokenUsage/TokenUsageOverview.swift")).not.toContain(
			"func link(dark:",
		);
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
