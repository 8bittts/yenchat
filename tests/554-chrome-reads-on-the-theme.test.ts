import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// These three surfaces fill themselves with the theme's background. The window
// around them can have the other appearance (`window-theme = system`, or OSC 11),
// so each takes the scheme of its own text from the color it draws.
// `TerminalChromeAppearanceTests` renders the sidebar and the activity badge; the
// pane header needs a live terminal surface, so only this test covers it.
const FEATURES = "yen-terminal/overlays/macos/Sources/Features";
const SURFACES = {
	"Command Palette/CommandPalette.swift": "ColorScheme(on: backgroundColor)",
	"Splits/TerminalSplitTreeView.swift":
		"ColorScheme(on: Color(nsColor: baseBackgroundColor))",
	"TabSidebar/TabSidebarView.swift": "ColorScheme(on: chrome.backgroundColor)",
};

describe("chrome that draws the theme's background", () => {
	for (const [file, scheme] of Object.entries(SURFACES)) {
		test(`${file} takes its text scheme from that background`, () => {
			const source = readFileSync(
				join(import.meta.dir, "..", FEATURES, file),
				"utf8",
			);
			expect(source.includes(`.environment(\\.colorScheme, ${scheme})`)).toBe(
				true,
			);
		});
	}
});
