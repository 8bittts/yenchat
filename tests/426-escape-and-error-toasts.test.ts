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
		const escapeBranch = swiftBlock(install, "if event.keyCode == 0x35");
		expect(escapeBranch).toContain("self.dismiss()");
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

describe("an error toast stays as long as a toast with an action", () => {
	// A failed Make YEN the Default Terminal shows the system's reason in an
	// error toast. It uses the toast system's existing longer duration, which
	// actionable toasts already have, and no new value.
	const toast = read("Sources/Features/Terminal/MessageToast.swift");
	const policy = swiftBlock(toast, "enum MessageToastAccessibility");

	test("the toast system keeps its 2 durations", () => {
		expect(policy).toContain("static let briefDelay: TimeInterval = 2");
		expect(policy).toContain("static let actionDelay: TimeInterval = 8");
		const delay = swiftBlock(policy, "static func autoDismissDelay(");
		expect(delay.match(/\b\d+(\.\d+)?\b/g) ?? []).toEqual([]);
		expect(delay).toContain(
			"guard hasAction else { return isError ? actionDelay : briefDelay }",
		);
	});

	test("an error status toast asks for the longer duration", () => {
		expect(toast).toContain("var isError = false");
		expect(swiftBlock(toast, ".onChange(of: trigger)")).toContain(
			"isError: isError,",
		);
		expect(read("Sources/Features/Terminal/LayoutStatusToast.swift")).toContain(
			"isError: severity == .error",
		);
		const app = read("Sources/App/AppDelegate.swift");
		expect(swiftBlock(app, "@IBAction func setAsDefaultTerminal(")).toContain(
			"LayoutStatusSeverity.error.rawValue",
		);
	});

	test("a native test covers the error duration", () => {
		const tests = read("Tests/Helpers/DisabledFeatureToastTests.swift");
		expect(tests).toContain("isError: true");
		expect(tests).toContain("MessageToastAccessibility.actionDelay");
	});
});
