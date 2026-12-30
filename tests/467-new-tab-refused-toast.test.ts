import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

// Where a tab cannot open (non-native full screen, the Quick Terminal, no window
// decorations), the terminal's toast stack says so. TerminalToastPayloadTests
// proves that the toast reaches the window it names. This runs the 4 ways to ask
// for a tab, up to the point where the tab would open. There is no AppKit here,
// so an alert in one of them would not build.

const inherited = (path: string) =>
	readFileSync(
		join(process.cwd(), "yen-app/inherited/macos/Sources", path),
		"utf8",
	);
const terminal = inherited("Features/Terminal/TerminalController.swift");
const quick = inherited("Features/QuickTerminal/QuickTerminalController.swift");
const callbacks = readFileSync(
	"yen-terminal/overlays/macos/Sources/YEN/EngineCallbacks.swift",
	"utf8",
);
const member = (source: string, head: string) =>
	`${head} ${swiftBlock(source, head)}`;

const program = new SwiftProgram(
	[],
	() => `
import Foundation

var posted = "nothing"
enum NewTabRefusal: String {
    case fullScreen, quickTerminal, noWindowDecorations
    func post(in window: NSWindow?) { posted = window == nil ? "no window" : rawValue }
}
enum SwiftUI { typealias Notification = Foundation.Notification }
final class NSWindow { var windowController: AnyObject? }
struct Style { let isFullscreen, supportsTabs: Bool }

final class TerminalController {
    var fullscreenStyle: Style?
    static func newWindow(_ yen: YEN.App, withBaseConfig: YEN.SurfaceConfiguration?, withParent: NSWindow?) -> TerminalController {
        posted = "a window"
        return TerminalController()
    }
    static func newTab(
        _ yen: YEN.App, from parent: NSWindow? = nil, withBaseConfig baseConfig: YEN.SurfaceConfiguration? = nil
    ) -> TerminalController? {
${swiftBlock(terminal, "static func newTab(").slice(1).split("        // Create a new window and add it to the parent")[0]}
        posted = "a tab"
        return nil
    }
}

final class QuickTerminalController {
    let window: NSWindow? = NSWindow()
    ${member(quick, "func newTab(_ sender: Any?)")}
    ${member(quick, "func onNewTab(notification: SwiftUI.Notification)")}
}

struct yen_app_t {}
enum Tag { case app, surface }
let YEN_TARGET_APP = Tag.app, YEN_TARGET_SURFACE = Tag.surface, YEN_SURFACE_CONTEXT_TAB = 0
struct yen_target_s { let tag: Tag, target: (surface: YEN.SurfaceView?, Int) }
func yen_surface_inherited_config(_ surface: YEN.SurfaceView, _ context: Int) -> Int { 0 }

enum YEN {
    struct SurfaceConfiguration { init(from: Int) {} }
    final class SurfaceView { var window: NSWindow? = NSWindow(), decorations = true }
    enum Notification {
        static let yenNewTab = Foundation.Notification.Name("tab"), NewSurfaceConfigKey = "config"
    }
    final class App {
        struct State { let config: (windowDecorations: Bool, Int) }
        static func surfaceView(from surface: SurfaceView) -> SurfaceView? { surface }
        static func appState(fromView view: SurfaceView) -> State? { State(config: (view.decorations, 0)) }
        ${member(callbacks, "static func newTab(_ app: yen_app_t, target: yen_target_s)")}
    }
}

/// What the user gets for a request.
func say(_ name: String, _ ask: () -> Void) {
    posted = "nothing"
    ask()
    print(name + ": " + posted)
}
func terminalTab(_ style: Style?) {
    let parent = NSWindow(), controller = TerminalController()
    (controller.fullscreenStyle, parent.windowController) = (style, controller)
    _ = TerminalController.newTab(YEN.App(), from: parent)
}
say("window") { terminalTab(nil) }
say("native full screen") { terminalTab(Style(isFullscreen: true, supportsTabs: true)) }
say("non-native full screen") { terminalTab(Style(isFullscreen: true, supportsTabs: false)) }
say("after non-native full screen") { terminalTab(Style(isFullscreen: false, supportsTabs: false)) }

let quickTerminal = QuickTerminalController()
say("Quick Terminal, from the menu") { quickTerminal.newTab(nil) }
for (name, owner) in [("Quick Terminal, from its pane", quickTerminal as AnyObject), ("another window, heard there", TerminalController())] {
    let pane = YEN.SurfaceView()
    pane.window!.windowController = owner
    say(name) { quickTerminal.onNewTab(notification: Notification(name: YEN.Notification.yenNewTab, object: pane)) }
}

_ = NotificationCenter.default.addObserver(forName: YEN.Notification.yenNewTab, object: nil, queue: nil) { _ in posted = "a request" }
for decorations in [true, false] {
    let pane = YEN.SurfaceView()
    pane.decorations = decorations
    say("shortcut, decorations \\(decorations)") { YEN.App.newTab(yen_app_t(), target: .init(tag: .surface, target: (pane, 0))) }
}
`,
);

test("a tab that cannot open says why in the window where it was asked for", () => {
	expect(program.run([]).trim().split("\n")).toEqual([
		"window: a tab",
		"native full screen: a tab",
		"non-native full screen: fullScreen",
		"after non-native full screen: a tab",
		"Quick Terminal, from the menu: quickTerminal",
		"Quick Terminal, from its pane: quickTerminal",
		"another window, heard there: nothing",
		"shortcut, decorations true: a request",
		"shortcut, decorations false: noWindowDecorations",
	]);
}, 60_000);
