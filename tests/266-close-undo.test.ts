import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// Two handlers of the app that a person meets at the end of a window or of the
// app, run as they ship with stand-ins for what they reach.
// tests/656-undo-close-window-tabs.test.ts runs the undo that opens the window again.

const features = "yen-app/inherited/macos/Sources/Features";
const CLOSE = "func windowWillClose(_ notification: Notification)";
const QUIT = "func handleQuitScriptCommand(_: NSScriptCommand)";
const GUARD = "func validateScript(command: NSScriptCommand) -> Bool";

/** The method `head` of a shipped source, with its body. */
const shipped = (path: string, head: string) =>
	`${head} ${swiftBlock(readFileSync(join(features, path), "utf8"), head)}`;
const controller = "Terminal/BaseTerminalController.swift";
const scripting = "AppleScript/AppDelegate+AppleScript.swift";

const program = () => `
import Foundation

final class Window { var contentView: AnyObject?; let undoManager: UndoManager? = UndoManager() }
struct Pane { let id = 0, processExited = false }
enum PersistentSessions {
    static func panesLeftClosingWindow(_ panes: [(Int, Bool)], undoExpiration: Int) {}
}
extension Notification.Name {
    static let terminalWindowBellDidChangeNotification = Self("bell")
    static let terminalWindowHasBellKey = "bell"
}
final class Controller {
    var window: Window? = Window(), surfaceTree = [Pane()], bell = false
    let undoExpiration = 0
    func cancelPendingClipboardConfirmation(for pane: Pane) {}
    ${shipped(controller, CLOSE)}
}

/// Closes a window inside the open undo group of its event, and says what is left to undo.
func close(alsoOpen other: NSObject?) -> Bool {
    let controller = Controller()
    let undo = controller.window!.undoManager!
    undo.groupsByEvent = false
    if let other {
        undo.beginUndoGrouping()
        undo.registerUndo(withTarget: other) { _ in }
        undo.endUndoGrouping()
    }
    undo.beginUndoGrouping()
    undo.registerUndo(withTarget: controller) { _ in }
    controller.windowWillClose(Notification(name: Notification.Name("close")))
    undo.endUndoGrouping()
    var turned = false
    DispatchQueue.main.async { turned = true }
    while !turned { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
    return undo.canUndo
}
print("undo after the close:", close(alsoOpen: nil))
print("undo of another window:", close(alsoOpen: NSObject()))

let errAEEventNotPermitted = -1743
final class NSScriptCommand { var scriptErrorNumber = 0, scriptErrorString: String? }
final class App {
    let isAppleScriptEnabled = false
    func terminate(_ sender: Any?) { print("quits") }
    ${shipped(scripting, QUIT)}
    ${shipped(scripting, GUARD)}
}
let command = NSScriptCommand()
App().handleQuitScriptCommand(command)
print("another command:", App().validateScript(command: command), command.scriptErrorNumber)
`;

test("a closed window leaves no undo of its own, and the quit event quits with AppleScript off", () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-266-"));
	try {
		const main = join(dir, "main.swift");
		writeFileSync(main, program());
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				...["swiftc", "-swift-version", "5"],
				...["-module-cache-path", join(dir, "modules")],
				...["-o", join(dir, "program"), main],
			],
			{ encoding: "utf8" },
		);
		expect(built.status, built.stderr).toBe(0);
		const ran = spawnSync(join(dir, "program"), [], {
			encoding: "utf8",
			timeout: 60_000,
		});
		expect(ran.stdout.trim().split("\n"), ran.stderr).toEqual([
			"undo after the close: false",
			"undo of another window: true",
			"quits",
			"another command: false -1743",
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 180_000);
