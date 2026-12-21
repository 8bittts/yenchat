import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// `TerminalViewContainer.layout()` calls `UpdateTitlebarStatus.attach()` on each
// layout pass, so a live resize must not search the titlebar by class name each
// time. The found toolbar view is kept while it is still in this window's
// titlebar. Nothing here compiles, so this reads the source.

const overlays = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const status = readFileSync(
	join(overlays, "Features/Update/UpdateTitlebarStatus.swift"),
	"utf8",
);

/** The text of one member, from its opening to its closing brace. */
function member(opening: string): string {
	const start = status.indexOf(opening);
	expect(start, opening).toBeGreaterThanOrEqual(0);
	return status.slice(start, status.indexOf("\n    }\n", start));
}

describe("the titlebar status", () => {
	test("keeps the toolbar view it found, weakly", () => {
		expect(status).toContain("private weak var foundToolbarView: NSView?");
	});

	test("returns the kept view before it searches", () => {
		const find = member("private func currentToolbarView() -> NSView? {");
		const kept = find.indexOf(
			"if let foundToolbarView, foundToolbarView.isDescendant(of: titlebar) { return foundToolbarView }",
		);
		const search = find.indexOf(
			'titlebar.firstDescendant(withClassName: "NSToolbarView")',
		);
		expect(kept).toBeGreaterThan(0);
		expect(search).toBeGreaterThan(kept);
	});

	test("reads the titlebar from the window, which holds it in full screen too", () => {
		expect(member("private func currentToolbarView() -> NSView? {")).toContain(
			"window?.titlebarView",
		);
	});

	test("searches by class name in one place", () => {
		expect(status.match(/firstDescendant\(/g)?.length).toBe(1);
		expect(member("func attach() {")).toContain(
			"let toolbarView = currentToolbarView()",
		);
	});
});
