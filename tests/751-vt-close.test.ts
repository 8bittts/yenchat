import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const program = new SwiftProgram([], () => {
	const root = "yen-app/inherited/macos/Sources";
	const controller = readFileSync(
		`${root}/Features/Terminal/BaseTerminalController.swift`,
		"utf8",
	);
	const view = readFileSync(
		`${root}/YEN/Surface View/SurfaceView_AppKit.swift`,
		"utf8",
	);
	const boundary = readFileSync(
		"yen-terminal/overlays/macos/Sources/YEN/EngineBoundary.swift",
		"utf8",
	);
	const leaf = "final class DeveloperPhysicalLeaf<Session: AnyObject>";
	const method = (head: string, source = view) =>
		`${head} ${swiftBlock(source, head)}`;
	return `
import Foundation
@MainActor ${method(leaf, boundary)}

enum NSSound { static func beep() {} }
@MainActor final class Window {
    weak var windowController: BaseTerminalController?
    var firstResponder: AnyObject?
    var attachedSheet: AnyObject?
    let isKeyWindow = true
}
@MainActor final class BaseTerminalController {
    var window: Window?
    var surfaceTree: [YEN.SurfaceView] = []
    var focusedSurface: YEN.SurfaceView?
    static func controller(owning view: YEN.SurfaceView) -> BaseTerminalController? {
        view.directOwner
    }
    func closeSurface(_ view: YEN.SurfaceView, withConfirmation: Bool) {
        precondition(!withConfirmation && surfaceTree == [view])
        print("removed", view.physicalLeaf?.closed == true)
        surfaceTree = []
        view.detachDirect(from: self)
    }
    ${method("func close(_ sender: Any)", controller)}
}
protocol YENVTManagedKeys { func forgetAllKeys() }
struct Unreachable {
    var view: NSObject { fatalError() }
    func detach(_ ticket: Int) { fatalError() }
    func requestDirectLayout() { fatalError() }
    enum Action { case requestClose }
    func send(_ action: Action) { fatalError() }
    func shortcut(via: Int, addressedTo: YEN.SurfaceView, _ body: (Int) -> Void) throws { fatalError() }
    func close() { fatalError() }
    func error(_ message: String) { fatalError() }
}
enum YEN {
    static let logger = Unreachable()
    @MainActor final class SurfaceView: NSObject {
        static let pendingDirect = NSHashTable<SurfaceView>.weakObjects()
        let isDeveloperSplit = true, developerHasFocus = false, needsConfirmQuit = false
        var window: Window?
        var directOwner: BaseTerminalController?
        var physicalLeaf: DeveloperPhysicalLeaf<NSObject>?
        var physicalTicket: DeveloperPhysicalLeaf<NSObject>.Ticket?
        var physicalFont: Data? = Data([1])
        var surfaceModel: Unreachable?, directRoute: Unreachable?, ticket: Int?
        var developerSurface: Unreachable?, directScroll: Unreachable?
        func discardStoppedDeveloperSplit(from owner: BaseTerminalController) -> Bool { false }
        func performBinding(_ name: String) { fatalError() }
        func focusDidChange(_ focused: Bool) {}
        ${method("func invalidateDirectMount()")}
        ${method("func detachDirect(from owner: BaseTerminalController)")}
        ${method("func cancelDirect()")}
        ${method("func closeSurface(_ sender: Any?)")}
    }
}

for mode in ["wrapper", "controller", "sheet", "detached"] {
    let owner = BaseTerminalController(), window = Window(), view = YEN.SurfaceView()
    owner.window = window
    window.windowController = owner
    window.firstResponder = view
    view.window = window
    let leaf = DeveloperPhysicalLeaf<NSObject>(current: { _, _, _, _ in true },
        makeV2: { _, fit, _, flag in
            if fit.widthPoints < 10 { flag = 1; print(mode, "waiting"); return nil }
            flag = 0
            print(mode, "launch")
            return NSObject()
        }, attach: { _, _ in }, dispose: { _ in })
    view.physicalLeaf = leaf
    @MainActor func mount(_ width: Double) {
        owner.surfaceTree = [view]
        view.directOwner = owner
        guard let key = leaf.mount(owner: owner, window: window, scale: 1) else { return }
        view.physicalTicket = key
        if let font = view.physicalFont { leaf.font(font, for: key) }
        leaf.layout(width: width, height: 40, for: key)
    }
    mount(1)
    if mode == "sheet" { window.attachedSheet = NSObject() }
    if mode == "detached" { view.detachDirect(from: owner) }
    if mode == "wrapper" { view.closeSurface(nil) } else { owner.close(0) }
    window.attachedSheet = nil
    // Undo retains the same leaf. Only a rejected close may still start it.
    mount(80)
}
`;
}, ["-swift-version", "6", "-DDEBUG", "-DYEN_VT_DEBUG", "-j", "1"]);

test("Cancel a developer split before removing a pending wrapper", () => {
	expect(program.run([]).trim().split("\n")).toEqual([
		"wrapper waiting",
		"removed true",
		"controller waiting",
		"removed true",
		"sheet waiting",
		"sheet launch",
		"detached waiting",
		"detached launch",
	]);
});
