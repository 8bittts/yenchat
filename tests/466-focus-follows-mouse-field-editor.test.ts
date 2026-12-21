import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// With `focus-follows-mouse`, the pointer moves the focus to the pane under it.
// While the user types in an inline rename (pane header, sidebar row, titlebar
// tab) the window's first responder is AppKit's field editor, and moving the
// focus ends the rename. Nothing here compiles, so this reads the source.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift",
	),
	"utf8",
);

describe("focus-follows-mouse", () => {
	const start = source.indexOf(
		"override func mouseMoved(with event: NSEvent) {",
	);
	const body = source.slice(start, source.indexOf("\n        }\n", start));

	test("has one site that moves the focus", () => {
		expect(start).toBeGreaterThan(0);
		expect(source.match(/controller\.focusFollowsMouse\b/g)?.length).toBe(1);
		expect(body.match(/YEN\.moveFocus\(to: self\)/g)?.length).toBe(1);
	});

	test("leaves a field editor alone", () => {
		const condition = body.slice(
			body.indexOf("if let window,"),
			body.indexOf("YEN.moveFocus(to: self)"),
		);
		expect(condition).toContain("controller.focusFollowsMouse");
		expect(condition).toContain("!controller.commandPaletteIsShowing,");
		expect(condition).toContain(
			"(window.firstResponder as? NSText)?.isFieldEditor != true,",
		);
	});

	test("still reports the pointer to the engine first", () => {
		expect(body.indexOf("surfaceModel.sendMousePos(mouseEvent)")).toBeLessThan(
			body.indexOf("if let window,"),
		);
	});
});
