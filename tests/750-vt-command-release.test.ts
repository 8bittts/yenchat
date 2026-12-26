import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

// ManagedRoutingTests covers the child's press history. Here the Debug
// protocol reports a single outstanding Command press on the original view.
const program = new SwiftProgram([
	"yen-terminal/overlays/macos/Sources/YEN/DeveloperPaneRoute.swift",
], () => {
	const source = readFileSync(
		"yen-app/inherited/macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift",
		"utf8",
	);
	const method = (head: string) => `${head} ${swiftBlock(source, head)}`;
	const callback = swiftBlock(
		source,
		"override func viewDidChangeBackingProperties()",
	);
	const backing = /#if DEBUG && YEN_VT_DEBUG([\s\S]*?)#endif/.exec(
		callback,
	)?.[1];
	if (!backing?.trim()) throw new Error("Missing Debug backing change handler");
	const attach = swiftBlock(source, "private func attachDirect(");
	return `
import Foundation
import YenVTDebug

struct NSEvent {
    enum Kind { case keyUp, keyDown }
    enum Flag { case command, function }
    let window: Window
    let keyCode: UInt16
    let type = Kind.keyUp
    let modifierFlags: Set<Flag> = [.function]
}
@MainActor final class Window {
    var windowController: AnyObject?
    var firstResponder: AnyObject?
    var attachedSheet: AnyObject?
    let isKeyWindow = true, isVisible = true
    func makeFirstResponder(_ target: AnyObject?) -> Bool { firstResponder = target; return true }
}
@MainActor final class TerminalController {
    var window: Window?
    var surfaceTree: [YEN.SurfaceView] = []
    var focusedSurface: YEN.SurfaceView?
    func focusedSurfaceDidChange(to leaf: YEN.SurfaceView?) { focusedSurface = leaf }
}
enum BaseTerminalController {
    @MainActor static func controller(owning leaf: YEN.SurfaceView) -> AnyObject? {
        leaf.window?.windowController
    }
}
enum PaneSessionState { case local
    static func of(paneID: UUID) -> Self { .local }
}
@MainActor class NSView: NSObject {
    weak var window: Window?
    weak var superview: NSView?
    let isHiddenOrHasHiddenAncestor = false
    func keyUp(with event: NSEvent) { print("unexpected wrapper delivery") }
}
final class Receiver: NSView, YENVTManagedKeys {
    let name: String
    init(_ name: String) { self.name = name }
    var held = true
    func ownsCommandKey(_ code: UInt16) -> Bool { held && name == "owner" && code == 126 }
    func forgetKey(_ code: UInt16) { print("unexpected discard") }
    func forgetAllKeys() { held = false }
    override func keyUp(with event: NSEvent) {
        held = false
        let responder = window?.firstResponder as? Receiver
        print(name, event.keyCode, event.modifierFlags == [.function], responder?.name ?? "none")
    }
}
@MainActor final class Session: DeveloperPaneSession {
    let view: NSView
    init(_ view: NSView) { self.view = view }
    func inputText(_ text: String) throws { fatalError() }
    func close() {}
}
class Layout {
    func requestDirectLayout() {}
}
class Physical {
    func detach(_ id: Int) {}
}
enum YEN {
    final class SurfaceView: NSView {
        typealias Route = DeveloperPaneRoute<TerminalController, SurfaceView, Session>
        let id = UUID(), isDeveloperSplit = true
        let surfaceModel: Int? = nil
        var focused: Bool { (window?.windowController as? TerminalController)?.focusedSurface === self }
        var directRoute: Route?
        var ticket: Route.Ticket?
        var developerSurface: Session?
        var physicalTicket: Int? = 1
        let physicalLeaf: Physical? = Physical()
        let directScroll: Layout? = Layout()
        ${method("func invalidateDirectMount()")}
        func backingChanged() { ${backing} }
        func remount() throws {
            let direct = developerSurface!
            let directRoute = directRoute!
            let owner = window!.windowController as! TerminalController
            do ${swiftBlock(attach, "do ")}
        }
        ${method("func releaseDirectCommand(_ event: NSEvent) -> Bool")}
        ${method("func localEventKeyUp(_ event: NSEvent) -> NSEvent?")}
    }
}

let window = Window(), controller = TerminalController()
window.windowController = controller
controller.window = window
@MainActor func mount(_ name: String) throws -> YEN.SurfaceView {
    let leaf = YEN.SurfaceView(), child = Receiver(name)
    leaf.window = window
    child.window = window
    child.superview = leaf
    controller.surfaceTree.append(leaf)
    leaf.developerSurface = Session(child)
    let route = YEN.SurfaceView.Route(leaf.developerSurface!, for: leaf)
    leaf.directRoute = route
    leaf.ticket = try route.mount(owner: controller, leaf: leaf)
    controller.focusedSurface = leaf
    window.firstResponder = child
    return leaf
}
let owner = try mount("owner")
if let mode = CommandLine.arguments.last, ["gap", "remount", "detach"].contains(mode) {
    let child = window.firstResponder
    if mode == "detach" { owner.invalidateDirectMount() }
    else { owner.backingChanged() }
    if mode != "gap" { try owner.remount() }
    precondition(window.firstResponder === child)
    let event = NSEvent(window: window, keyCode: 126)
    print(owner.localEventKeyUp(event) == nil, owner.localEventKeyUp(event) == nil)
    exit(0)
}
let peer = try mount("peer")
let order = CommandLine.arguments.last == "owner-first" ? [owner, peer] : [peer, owner]
for code: UInt16 in [125, 126] {
    let event = NSEvent(window: window, keyCode: code)
    let handled = order.contains { leaf in
        if code == 126 { print(leaf === owner ? "owner monitor" : "peer monitor") }
        return leaf.localEventKeyUp(event) == nil
    }
    print(code, handled)
}
`;
}, [
	"-swift-version",
	"6",
	"-DDEBUG",
	"-DYEN_VT_DEBUG",
	"-I",
	"yen-vt/Debug",
	"-j",
	"1",
]);

function checkKeyRelease(order: "owner-first" | "peer-first") {
	expect(program.run([order]).trim().split("\n")).toEqual([
		"125 false",
		...(order === "peer-first" ? ["peer monitor"] : []),
		"owner monitor",
		"owner 126 true peer",
		"126 true",
	]);
}

test("Command lifts before key-up after focus moves, owner-first", () => {
	checkKeyRelease("owner-first");
});

test("Command lifts before key-up after focus moves, peer-first", () => {
	checkKeyRelease("peer-first");
});

function checkBackingChange(mode: string) {
	expect(program.run([mode]).trim()).toBe(
		mode === "detach" ? "false false" : "owner 126 true owner\ntrue false",
	);
}

test("deliver a held Command release during a backing scale change", () => {
	checkBackingChange("gap");
});

test("deliver a held Command release after layout remounts the same pane", () => {
	checkBackingChange("remount");
});

test("cancel held Command ownership on detach", () => {
	checkBackingChange("detach");
});
