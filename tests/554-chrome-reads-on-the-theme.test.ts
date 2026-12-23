import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// These surfaces fill themselves with the theme's background. The window around
// them can have the other appearance (`window-theme = system`, or OSC 11), so
// each takes the scheme of its own text from the color it draws. The native
// `TerminalChromeAppearanceTests` renders the sidebar and the activity badge.
// The command palette and the pane header have no rendering test, so this reads
// their source.
const FEATURES = "yen-terminal/overlays/macos/Sources/Features";

test.each([
	["Command Palette/CommandPalette.swift", "backgroundColor"],
	["Splits/TerminalSplitTreeView.swift", "Color(nsColor: baseBackgroundColor)"],
])("%s takes its text scheme from the background it draws", (file, color) => {
	const source = readFileSync(join(process.cwd(), FEATURES, file), "utf8");
	expect(source).toContain(
		`.environment(\\.colorScheme, ColorScheme(on: ${color}))`,
	);
});
