import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The frame publisher behind the focused-split outline holds the surface it
// watches. A closed pane can stay the last focused one, so the view may hand
// over only a surface that is still in the tree, or the closed pane's terminal
// stays open. ClosedPaneReleaseTests covers the controller's side.

const view = readFileSync(
	join(
		process.cwd(),
		"yen-terminal/overlays/macos/Sources/Features/Terminal/TerminalView.swift",
	),
	"utf8",
);

describe("focused-split frame events", () => {
	test("watch only a surface that is still in the tree", () => {
		const start = view.indexOf(".onReceive(frameEvents.publisher(");
		expect(start).toBeGreaterThan(0);
		const call = view.slice(start, view.indexOf(")) {", start));
		expect(call).toContain("surface: observedSurface,");

		const property = view.indexOf(
			"private var observedSurface: YEN.SurfaceView? {",
		);
		expect(property).toBeGreaterThan(0);
		const body = view.slice(property, view.indexOf("\n    }\n", property));
		expect(body).toContain("viewModel.surfaceTree.contains(surface)");
	});
});
