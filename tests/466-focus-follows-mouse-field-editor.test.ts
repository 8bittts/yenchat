import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

// With `focus-follows-mouse`, the pointer moves the focus to the pane under it.
// While the user types in an inline rename (pane header, sidebar row, titlebar
// tab) the window's first responder is AppKit's field editor, and moving the
// focus ends the rename. This runs the shipped method in a made-up window.

const source = readFileSync(
	join(
		process.cwd(),
		"yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift",
	),
	"utf8",
);
const head = "func mouseMoved(with event: NSEvent)";

const program = new SwiftProgram(
	[],
	() => `
import CoreGraphics
import Foundation

enum YEN {
    enum Input {
        struct Mods { init(nsFlags: Int) {} }
        struct MousePosEvent { let x, y: CGFloat, mods: Mods }
    }
    static func moveFocus(to view: Pane) { view.log.append("focus") }
}
final class NSEvent { let locationInWindow = NSPoint(x: 30, y: 20), modifierFlags = 0 }
final class NSText { let isFieldEditor: Bool; init(isFieldEditor: Bool) { self.isFieldEditor = isFieldEditor } }
final class BaseTerminalController { var commandPaletteIsShowing = false, focusFollowsMouse = true }
final class Window { var windowController: Any? = BaseTerminalController(), firstResponder: Any?, isKeyWindow = true }
final class Pane {
    struct Engine {
        let pane: Pane
        func sendMousePos(_ event: YEN.Input.MousePosEvent) { pane.log.append("pointer \\(Int(event.x)),\\(Int(event.y))") }
    }
    var log: [String] = [], focused = false, mouseLocationInSurface: NSPoint?
    let window: Window? = Window(), frame = NSRect(x: 0, y: 0, width: 100, height: 100)
    var surfaceModel: Engine? { Engine(pane: self) }
    var controller: BaseTerminalController { window!.windowController as! BaseTerminalController }
    func convert(_ point: NSPoint, from: Any?) -> NSPoint { point }
    ${head} ${swiftBlock(source, head)}
}

let cases: [(String, (Pane) -> Void)] = [
    ("another pane", { _ in }),
    ("a text view that is no field editor", { $0.window!.firstResponder = NSText(isFieldEditor: false) }),
    ("an inline rename", { $0.window!.firstResponder = NSText(isFieldEditor: true) }),
    ("the command palette", { $0.controller.commandPaletteIsShowing = true }),
    ("a window behind", { $0.window!.isKeyWindow = false }),
    ("the focused pane", { $0.focused = true }),
    ("the setting off", { $0.controller.focusFollowsMouse = false }),
]
for (name, change) in cases {
    let pane = Pane()
    change(pane)
    pane.mouseMoved(with: NSEvent())
    print(name + ": " + pane.log.joined(separator: ", "))
}
`,
);

test("the pointer moves the focus to a pane, but not out of a text field, and the engine always hears of it", () => {
	expect(program.run([]).trim().split("\n")).toEqual([
		"another pane: pointer 30,80, focus",
		"a text view that is no field editor: pointer 30,80, focus",
		"an inline rename: pointer 30,80",
		"the command palette: pointer 30,80",
		"a window behind: pointer 30,80",
		"the focused pane: pointer 30,80",
		"the setting off: pointer 30,80",
	]);
}, 60_000);
