import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Closes a window with tabs, undoes it with the shipped undo code, and reads
// the tabs that came back. The windows are stand-ins that keep AppKit's rules:
// `.above` puts a tab directly after the receiver, showing a tab selects it,
// and a window shown while its tabbing mode is `.preferred` joins another one.

const sources = "yen-app/inherited/macos/Sources";
const read = (path: string) => readFileSync(join(sources, path), "utf8");
const controller = read("Features/Terminal/TerminalController.swift");
const root = mkdtempSync(join(tmpdir(), "yen-undo-tabs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The shipped declaration that starts with `head`, to the brace that closes it. */
function shipped(head: string): string {
	const at = controller.indexOf(`    ${head}`);
	expect(at, head).toBeGreaterThan(0);
	const end = controller.indexOf("\n    }\n", at);
	expect(end, head).toBeGreaterThan(at);
	return controller.slice(at, end + 7);
}

const neighbors = `
import Foundation

final class NSWindowTabGroup {
    var windows: [NSWindow] = []
    weak var selectedWindow: NSWindow?
}
class NSWindow: Equatable {
    enum OrderingMode { case above, below }
    enum TabbingMode { case automatic, preferred }
    static var visible: [NSWindow] = []
    static weak var key: NSWindow?
    static func == (a: NSWindow, b: NSWindow) -> Bool { a === b }
    var frame = NSRect(), tabbingMode = TabbingMode.preferred
    unowned let windowController: AnyObject?
    private(set) var tabGroup: NSWindowTabGroup?
    var isKeyWindow: Bool { NSWindow.key === self }
    init(_ controller: AnyObject) {
        windowController = controller
        DispatchQueue.main.async { self.tabbingMode = .automatic }
    }
    func setFrame(_ frame: NSRect, display: Bool) { self.frame = frame }
    func leaveGroup() {
        tabGroup?.windows.removeAll { $0 === self }
        tabGroup = nil
    }
    @discardableResult
    func addTabbedWindowSafely(_ window: NSWindow, ordered: OrderingMode) -> Bool {
        window.leaveGroup()
        if tabGroup == nil {
            tabGroup = NSWindowTabGroup()
            tabGroup!.windows = [self]
        }
        window.tabGroup = tabGroup
        let place = tabGroup!.windows.firstIndex(of: self)!
        tabGroup!.windows.insert(window, at: ordered == .above ? place + 1 : place)
        return true
    }
    func makeKeyAndOrderFront(_ sender: Any?) {
        if !NSWindow.visible.contains(self) {
            if tabbingMode == .preferred, tabGroup == nil, let other = NSWindow.visible.last {
                other.addTabbedWindowSafely(self, ordered: .above)
            }
            NSWindow.visible.append(self)
        }
        NSWindow.key = self
        tabGroup?.selectedWindow = self
    }
    func close() {
        NSWindow.visible.removeAll { $0 === self }
        leaveGroup()
    }
}
enum TerminalTabColor { case none }
final class TerminalWindow: NSWindow { var tabColor = TerminalTabColor.none }
struct DockedSidebarWindowExpansion {}
final class TerminalViewContainer { var dockedSidebarWindowExpansion: DockedSidebarWindowExpansion? }
enum YENGeometryClamp { static func reachable(_ frame: NSRect) -> NSRect { frame } }
enum YEN {
    final class App {}
    final class SurfaceView { let id = UUID() }
    static func moveFocus(to: SurfaceView, from: SurfaceView?) {}
}
struct SplitTree<View>: Sequence {
    var views: [View] = []
    var first: View? { views.first }
    var isEmpty: Bool { views.isEmpty }
    func makeIterator() -> IndexingIterator<[View]> { views.makeIterator() }
}
extension Array { subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil } }
`;

const shippedController = `
import Foundation

var undo = ExpiringUndoManager()
class TerminalController {
    static var all: [TerminalController] = []
    let yen: YEN.App
    var surfaceTree: SplitTree<YEN.SurfaceView>
    var focusedSurface: YEN.SurfaceView?
    var titleOverride: String?
    var window: NSWindow?
    var terminalViewContainer: TerminalViewContainer?
    var undoManager: ExpiringUndoManager? { undo }
    let undoExpiration = Duration.seconds(60)
    var pendingInitialPresentation: DispatchWorkItem?
    init(_ yen: YEN.App, withSurfaceTree tree: SplitTree<YEN.SurfaceView>) {
        self.yen = yen
        surfaceTree = tree
        window = TerminalWindow(self)
        Self.all.append(self)
    }
    func showWindow(_ sender: Any?) { window?.makeKeyAndOrderFront(sender) }
${[
	"private func cancelPendingInitialPresentation()",
	"private func scheduleInitialPresentation(",
	"func closeWindowImmediately()",
	"private func registerUndoForCloseWindow()",
	"struct UndoState {",
	"convenience init(_ yen: YEN.App, with undoState: UndoState)",
	"private func queueUndoneWindow(",
	"private func finishUndoneWindow(",
	"var undoState: UndoState?",
]
	.map(shipped)
	.join("\n")}
}
`;

const main = `
import Foundation

let app = YEN.App()
func turns() { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
func open(_ title: String, after tab: TerminalController? = nil) -> TerminalController {
    let c = TerminalController(app, withSurfaceTree: SplitTree(views: [YEN.SurfaceView()]))
    c.titleOverride = title
    turns()
    tab?.window?.addTabbedWindowSafely(c.window!, ordered: .above)
    c.showWindow(nil)
    return c
}
func say(_ name: String) {
    var seen: [NSWindow] = []
    var groups: [String] = []
    for window in NSWindow.visible where !seen.contains(window) {
        let tabs = window.tabGroup?.windows ?? [window]
        seen += tabs
        groups.append(tabs.map { ($0.windowController as! TerminalController).titleOverride! + ($0.isKeyWindow ? "*" : "") }.joined())
    }
    print(name, groups.sorted().joined(separator: " "))
}
func close(_ titles: String, key: Int) {
    let other = open("x")
    var tabs: [TerminalController] = []
    for title in titles { tabs.append(open(String(title), after: tabs.last)) }
    tabs[key].showWindow(nil)
    turns()
    say("open")
    tabs[key].closeWindowImmediately()
    turns()
    say("closed")
    undo.undo()
    turns()
    say("undone")
    undo.redo()
    turns()
    say("redone")
    other.window?.close()
    undo = ExpiringUndoManager()
}
for titles in ["abc", "ab"] {
    for key in 0..<titles.count { close(titles, key: key) }
}
`;

test("undo of Close Window brings back the tabs in their order with the same one in front", () => {
	const files = [
		[
			"undo.swift",
			`import Foundation\n${read("Helpers/ExpiringUndoManager.swift")}`,
		],
		["duration.swift", read("Helpers/Extensions/Duration+Extension.swift")],
		["neighbors.swift", neighbors],
		["controller.swift", shippedController],
		["main.swift", main],
	].map(([name, text]) => {
		const path = join(root, name as string);
		writeFileSync(path, text as string);
		return path;
	});
	const binary = join(root, "run");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-suppress-warnings",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			...files,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	const ran = spawnSync(binary, [], { encoding: "utf8" });
	expect(ran.status, ran.stderr).toBe(0);
	expect(ran.stdout.trim().split("\n")).toEqual(
		["a*bc", "ab*c", "abc*", "a*b", "ab*"].flatMap((tabs) => [
			`open ${tabs} x`,
			"closed x",
			`undone ${tabs} x`,
			"redone x",
		]),
	);
}, 300_000);
