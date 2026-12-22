import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();

describe("close undo", () => {
	test("window close removes undo actions on the next turn", () => {
		const source = readFileSync(
			join(
				repoRoot,
				"yen-app/inherited/macos/Sources/Features/Terminal/BaseTerminalController.swift",
			),
			"utf8",
		);
		const close = source.slice(
			source.indexOf("func windowWillClose"),
			source.indexOf("func windowDidBecomeKey"),
		);
		expect(close).toContain("DispatchQueue.main.async");
		expect(close).toContain("closingUndo?.removeAllActions(withTarget: self)");
		expect(close).not.toContain(
			"window.undoManager?.removeAllActions(withTarget: self)",
		);
	});

	test("undo shows a closed window on the next turn and keeps its tab title", () => {
		const source = readFileSync(
			join(
				repoRoot,
				"yen-app/inherited/macos/Sources/Features/Terminal/TerminalController.swift",
			),
			"utf8",
		);
		const state = source.slice(
			source.indexOf("struct UndoState {"),
			source.indexOf("override func windowWillLoad"),
		);
		expect(state).toContain("let titleOverride: String?");
		expect(state).toContain("scheduleInitialPresentation {");
		expect(state).toContain("titleOverride = undoState.titleOverride");
		const opener = source.slice(
			source.indexOf(
				"convenience init(_ yen: YEN.App, with undoState: UndoState)",
			),
			source.indexOf("private func queueUndoneWindow"),
		);
		expect(opener).not.toContain("showWindow");
	});

	test("the quit event terminates when AppleScript is off", () => {
		const source = readFileSync(
			join(
				repoRoot,
				"yen-app/inherited/macos/Sources/Features/AppleScript/AppDelegate+AppleScript.swift",
			),
			"utf8",
		);
		const quit = source.slice(
			source.indexOf("func handleQuitScriptCommand"),
			source.indexOf("func handleNewTabScriptCommand"),
		);
		expect(quit).toContain("terminate(nil)");
		expect(quit).not.toContain("validateScript");
		expect(source).toContain(
			"func handleNewTabScriptCommand(_ command: NSScriptCommand)",
		);
		expect(source).toContain(
			"guard validateScript(command: command) else { return nil }",
		);
	});
});
