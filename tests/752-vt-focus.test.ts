import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const program = new SwiftProgram([], () => {
	const source = readFileSync(
		"yen-terminal/overlays/macos/Sources/App/DeveloperSplitMenu.swift",
		"utf8",
	);
	const action = swiftBlock(source, "func splitDirectVT(");
	const after = source.indexOf(action) + action.length;
	const end = source.lastIndexOf("\n}");
	expect(end).toBeGreaterThan(after);
	return `
import Foundation

// Advance layout and user actions between queue turns without sleeping.
@MainActor enum DispatchQueue {
    static var main: Self.Type { self }
    static var jobs: [() -> Void] = []
    static func asyncAfter(deadline: DispatchTime, execute: @escaping () -> Void) {
        jobs.append(execute)
    }
    static func step() { if !jobs.isEmpty { jobs.removeFirst()() } }
}
enum YEN {
    final class SurfaceView: NSObject {
        weak var window: TerminalWindow?
        var subviews: [SurfaceView] = []
        var isDeveloperSplit = false, processExited = false
        let acceptsFirstResponder = true, isHiddenOrHasHiddenAncestor = false
        let id = UUID(), canHostDeveloperSplit = true, surfaceModel: Int? = 1
    }
    enum DirectSurface {
        enum shutdown { static let acceptingLaunches = true, draining = false }
    }
}
enum PersistentSessions { static let isEnabled = false }
enum PaneSessionState { case local
    static func of(paneID: UUID) -> Self { .local }
}
@MainActor enum NSApp { static var keyWindow: AnyObject?; static let isActive = true }
final class TerminalWindow {
    weak var windowController: AnyObject?
    var firstResponder: YEN.SurfaceView?, attachedSheet: AnyObject?
    let isVisible = true
    func makeFirstResponder(_ view: YEN.SurfaceView) {
        print(view === (windowController as? TerminalController)?.surfaceTree.last ? "latest" : "stale")
        firstResponder = view
    }
}
final class TerminalController {
    let window: TerminalWindow? = TerminalWindow()
    let focusedSurface: YEN.SurfaceView? = YEN.SurfaceView()
    var surfaceTree: [YEN.SurfaceView] = []
    var yen: TerminalController { self }
    var paneFactory: TerminalController? { self }
    var commandPaletteIsShowing = false
    enum Direction { case right }
    func makeDeveloperSplit() throws -> YEN.SurfaceView {
        let leaf = YEN.SurfaceView()
        leaf.isDeveloperSplit = true
        return leaf
    }
    func insertSplit(at anchor: YEN.SurfaceView, direction: Direction,
                     make: () throws -> YEN.SurfaceView) throws -> YEN.SurfaceView? {
        let leaf = try make()
        surfaceTree.append(leaf)
        return leaf
    }
}
final class NSMenuItem {}
enum NSSound { static func beep() { fatalError() } }
@MainActor final class Delegate {
    enum logger { static func error(_ message: String) { fatalError(message) } }
    let directSplitItem: NSMenuItem? = NSMenuItem()
    var directSplitTarget: (TerminalController, YEN.SurfaceView)? ${swiftBlock(source, "var directSplitTarget:")}
    func splitDirectVT(_ sender: NSMenuItem) ${action}
    ${source.slice(after, end)}
}

for scenario in CommandLine.arguments.dropFirst() {
    print(scenario)
    let app = Delegate(), controller = TerminalController()
    let window = controller.window!, anchor = controller.focusedSurface!
    NSApp.keyWindow = window
    window.windowController = controller
    controller.surfaceTree = [anchor]
    anchor.window = window
    window.firstResponder = anchor
    @MainActor func insert() -> YEN.SurfaceView {
        app.splitDirectVT(app.directSplitItem!)
        let leaf = controller.surfaceTree.last!
        precondition(leaf.isDeveloperSplit)
        leaf.window = window
        return leaf
    }
    let leaf = insert()
    if scenario != "ready" {
        DispatchQueue.step()
        precondition(window.firstResponder === anchor)
    }
    switch scenario {
    case "peer": window.firstResponder = YEN.SurfaceView()
    case "sheet": window.attachedSheet = NSObject()
    case "removed": controller.surfaceTree = [anchor]
    case "exit": leaf.processExited = true
    case "newer": _ = insert()
    default: break
    }
    if scenario != "pending" {
        let child = YEN.SurfaceView()
        child.window = window
        leaf.subviews = [child]
        if scenario == "newer" {
            let next = YEN.SurfaceView()
            next.window = window
            controller.surfaceTree.last!.subviews = [next]
        }
    }
    for _ in 0..<16 { DispatchQueue.step() }
    precondition(DispatchQueue.jobs.isEmpty)
}
`;
}, ["-swift-version", "6", "-j", "1"]);

test("Focus an inserted developer split only while its original anchor stays active", () => {
	const cases = [
		"ready",
		"late",
		"peer",
		"sheet",
		"removed",
		"exit",
		"pending",
		"newer",
	];
	expect(program.run(cases).trim().split("\n")).toEqual([
		"ready",
		"latest",
		"late",
		"latest",
		"peer",
		"sheet",
		"removed",
		"exit",
		"pending",
		"newer",
		"latest",
	]);
});
