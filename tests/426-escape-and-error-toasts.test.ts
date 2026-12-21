import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// Loose ends of the toast and inline-edit surfaces. These are source
// contracts, read from the overlay because nothing compiles here.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const read = (rel: string) => readFileSync(join(macos, rel), "utf8");

describe("Escape reaches the field that holds focus", () => {
	// An inline rename in a terminal window (the split header, the docked
	// sidebar) gets Escape before the visible Scratchpad, whose monitor sees
	// every key press of the app.
	const monitor = read(
		"Sources/Features/Scratchpad/ScratchpadEventMonitor.swift",
	);

	test("the Scratchpad dismisses on Escape only through the pure rule", () => {
		const install = swiftBlock(monitor, "func installEscapeMonitor()");
		const escape = swiftBlock(install, "if event.keyCode == 0x35");
		expect(escape).toContain("self.dismiss()");
		expect(install).toContain(
			"Self.shouldDismissForEscape(\n                    eventWindowIsPanel: event.window === panel,\n                    eventWindowFirstResponder: event.window?.firstResponder",
		);
	});

	test("an active field editor in another window keeps Escape", () => {
		const rule = swiftBlock(monitor, "static func shouldDismissForEscape(");
		expect(rule).toMatch(/eventWindowIsPanel \|\| !/);
		expect(rule).toContain("isActiveFieldEditor(eventWindowFirstResponder)");
		expect(monitor).toContain("textView.isFieldEditor");
	});

	test("a native test covers the rule", () => {
		const tests = read("Tests/Scratchpad/ScratchpadControllerTests.swift");
		expect(tests).toContain("ScratchpadController.shouldDismissForEscape(");
		expect(tests).toContain("isFieldEditor = true");
	});
});
