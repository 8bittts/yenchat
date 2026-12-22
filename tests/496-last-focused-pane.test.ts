import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// While the palette, the search field or a pane rename has the keyboard, no
// surface has SwiftUI focus. The pane and its header then read the last focused
// surface from the environment, so the pane the user works in does not dim.
// The value reaches them only if the terminal view sets it.

const view = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/Terminal/TerminalView.swift",
	),
	"utf8",
);

test("the split tree gets the last focused surface", () => {
	const start = view.indexOf("TerminalSplitTreeView(");
	expect(start).toBeGreaterThan(0);
	const modifiers = view.slice(start, view.indexOf(".onAppear", start));
	expect(modifiers).toContain(".yenLastFocusedSurface(lastFocusedSurface)");
});
