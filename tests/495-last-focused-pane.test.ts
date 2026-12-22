import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const view = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/Terminal/TerminalView.swift",
	),
	"utf8",
);

describe("what the terminal view hands to its split tree", () => {
	// While the palette, the search field or a pane rename has the keyboard, no
	// surface has SwiftUI focus. The pane and its header then read the last
	// focused surface from the environment, so the pane in use does not dim.
	test("the split tree gets the last focused surface", () => {
		const start = view.indexOf("TerminalSplitTreeView(");
		expect(start).toBeGreaterThan(0);
		const modifiers = view.slice(start, view.indexOf(".onAppear", start));
		expect(modifiers).toContain(".yenLastFocusedSurface(lastFocusedSurface)");
	});
});
