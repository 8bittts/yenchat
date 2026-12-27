import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const root = "yen-app/inherited/macos/Sources";
const base = readFileSync(
	`${root}/Features/Terminal/BaseTerminalController.swift`,
	"utf8",
);
const terminal = readFileSync(
	`${root}/Features/Terminal/TerminalController.swift`,
	"utf8",
);
const surface = readFileSync(
	`${root}/YEN/Surface View/SurfaceView.swift`,
	"utf8",
);
const view = readFileSync(
	`${root}/YEN/Surface View/SurfaceView_AppKit.swift`,
	"utf8",
);

const flags = [
	...["-swift-version", "5", "-j", "1"],
	...["-D", "DEBUG", "-D", "YEN_VT_DEBUG"],
];

/** The declaration from `head` to its closing brace, signature included. */
const method = (source: string, head: string) => {
	const body = swiftBlock(source, head);
	const start = source.indexOf(head);
	return source.slice(start, source.indexOf(body, start) + body.length);
};

const navigation = new SwiftProgram(
	[],
	() => `
import Foundation

final class Window {
    var firstResponder: AnyObject?, attachedSheet: AnyObject?
    let isKeyWindow = true
    func makeFirstResponder(_ view: AnyObject?) { firstResponder = view }
}
enum SplitDirection { case next }
struct Node: Equatable { let view: YEN.SurfaceView }
struct Tree {
    var views: [YEN.SurfaceView] = [], zoomed: Node?
    var root: Tree? { self }
    func node(view: YEN.SurfaceView) -> Node? { views.contains(view) ? Node(view: view) : nil }
    func contains(_ view: YEN.SurfaceView) -> Bool { views.contains(view) }
    func focusTarget(for direction: SplitDirection, from node: Node) -> YEN.SurfaceView? {
        views.firstIndex(of: node.view).map { views[($0 + 1) % views.count] }
    }
}
func SplitTree(root: Tree?, zoomed: Node?) -> Tree { Tree(views: root!.views, zoomed: zoomed) }

enum YEN {
    enum Notification { static let SplitDirectionKey = "direction" }
    struct SplitFocusDirection { func toSplitTreeFocusDirection() -> SplitDirection { .next } }
    final class SurfaceView: NSObject {
        var window: Window?
        var directOwner: Controller?
        let isDeveloperSplit: Bool
        init(direct: Bool) { isDeveloperSplit = direct }
        func resignFirstResponder() -> Bool { true }
        ${method(view, "func restoreDirectFocus(in window: NSWindow)").replace("NSWindow", "Window")}
    }
    ${method(surface, "static func moveFocus(")}
}
final class Controller {
    struct Zoom { func contains(_ value: Navigation) -> Bool { true } }
    enum Navigation { case navigation }
    struct Derived { let splitPreserveZoom = Zoom() }
    let derivedConfig = Derived(), window: Window? = Window()
    var surfaceTree = Tree()
    var focusedSurface: YEN.SurfaceView?
    ${method(base, "func yenDidFocusSplit(")}
}

let controller = Controller()
let left = YEN.SurfaceView(direct: false)
let next = YEN.SurfaceView(direct: CommandLine.arguments[1] == "direct")
for pane in [left, next] {
    pane.window = controller.window
    pane.directOwner = controller
}
controller.surfaceTree.views = [left, next]
controller.focusedSurface = left
controller.window!.makeFirstResponder(left)
if CommandLine.arguments[2] == "present" {
    YEN.moveFocus(to: next)
} else {
    controller.yenDidFocusSplit(.init(name: .init("focus"), object: left, userInfo: [
        YEN.Notification.SplitDirectionKey: YEN.SplitFocusDirection()
    ]))
}
RunLoop.main.run(until: Date(timeIntervalSinceNow: 1))
print(controller.window!.firstResponder === next ? "next" : "stayed")
`,
	flags,
);

test("Next Split moves the keyboard to an engine pane", () => {
	expect(navigation.run(["engine", "next"]).trim()).toBe("next");
});

test("Next Split moves the keyboard to a direct pane", () => {
	expect(navigation.run(["direct", "next"]).trim()).toBe("next");
});

test("A jump from the palette or a notification moves the keyboard to its pane", () => {
	expect(navigation.run(["engine", "present"]).trim()).toBe("next");
	expect(navigation.run(["direct", "present"]).trim()).toBe("next");
});

const actions = [
	...`${base}\n${terminal}`.matchAll(
		/(?:@IBAction|@objc) func (\w+)\(_ sender: Any\??\) (\{[^}]*\})/g,
	),
].flatMap(([, name, body]) => (name && body ? [{ name, body }] : []));
/** Actions whose whole effect is a command for the focused pane's surface. */
const commands = actions
	.filter(({ body }) =>
		/^\{\s*(self\.)?focusedSurface\?\.surfaceModel\?\.send\(\.[^\n]*\)\s*\}$/.test(
			body,
		),
	)
	.map(({ name }) => name);

const menu = new SwiftProgram(
	[],
	() => `
import AppKit

final class SurfaceView { let isDeveloperSplit = true, searchState: Int? = nil }
class BaseTerminalController: NSObject {
    let focusedSurface: SurfaceView? = SurfaceView()
${actions.map(({ name }) => `    @objc func ${name}(_ sender: Any?) {}`).join("\n")}
    ${method(base, "func validateMenuItem(_ item: NSMenuItem)")}
}
struct Size { func isChanged(for window: NSWindow) -> Bool { false } }
struct Fullscreen { let isFullscreen = false }
extension NSWindow { var yenIsEffectivelyFullscreen: Bool { false } }
final class TerminalController: BaseTerminalController {
    let window: NSWindow? = nil, fullscreenStyle: Fullscreen? = nil, defaultSize: Size? = nil
    ${method(terminal, "override func validateMenuItem(_ item: NSMenuItem)")}
}
let controller = TerminalController()
for name in CommandLine.arguments.dropFirst() {
    let item = NSMenuItem(title: name, action: Selector(name + ":"), keyEquivalent: "")
    precondition(controller.responds(to: item.action!), name)
    if controller.validateMenuItem(item) { print(name) }
}
`,
	flags,
);

test("A direct pane offers no menu command that only an engine surface can run", () => {
	expect(commands).toContain("splitRight");
	expect(commands.length).toBeGreaterThan(10);
	expect(menu.run(commands).trim()).toBe("");
});
