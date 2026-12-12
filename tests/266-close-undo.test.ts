import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = process.cwd();

describe("close undo", () => {
	test("removal inside an open undo group leaves canUndo true, and removal after the group does not", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-undo-"));
		const source = join(dir, "main.swift");
		const binary = join(dir, "undo");
		writeFileSync(
			source,
			`import AppKit
let target = NSObject()
func fill(_ undo: UndoManager) {
    undo.registerUndo(withTarget: target) { _ in }
}
let inside = UndoManager()
inside.groupsByEvent = false
inside.beginUndoGrouping()
fill(inside)
inside.removeAllActions(withTarget: target)
inside.endUndoGrouping()
let later = UndoManager()
later.groupsByEvent = false
later.beginUndoGrouping()
fill(later)
later.endUndoGrouping()
later.removeAllActions(withTarget: target)
print("inside=\\(inside.canUndo) later=\\(later.canUndo)")
`,
		);
		const compiled = spawnSync(
			"swiftc",
			["-framework", "AppKit", "-o", binary, source],
			{ encoding: "utf8" },
		);
		expect(compiled.status, compiled.stderr).toBe(0);
		const ran = spawnSync(binary, { encoding: "utf8" });
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout.trim()).toBe("inside=true later=false");
		rmSync(dir, { recursive: true, force: true });
	});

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

	test("the undo-window helper leaves the restored controller unchanged", () => {
		const path = join(
			repoRoot,
			"yen-app/inherited/macos/Sources/Features/Terminal/TerminalController.swift",
		);
		const before = readFileSync(path);
		const ran = spawnSync(
			"python3",
			[join(repoRoot, "scripts/lib/undo-window-restore.py"), path],
			{ encoding: "utf8" },
		);
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout).toContain("idempotent skip");
		expect(readFileSync(path).equals(before)).toBe(true);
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
