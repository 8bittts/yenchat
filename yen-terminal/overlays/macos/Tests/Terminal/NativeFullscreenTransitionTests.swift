import AppKit
import Combine
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct NativeFullscreenTransitionTests {
    @Test func theShortcutIsIgnoredUntilAFullscreenTransitionEnds() throws {
        let (controller, window) = try terminalWindow()
        defer { cleanup(window) }
        let pane = try #require(controller.surfaceTree.first)
        controller.focusedSurface = pane
        let toggle = Notification(
            name: YEN.Notification.yenToggleFullscreen,
            object: pane,
            userInfo: [YEN.Notification.FullscreenModeKey: FullscreenMode.native]
        )
        func appKitPosts(_ name: Notification.Name) -> Notification { Notification(name: name, object: window) }

        // AppKit reports the start before `toggleFullScreen` returns.
        window.onToggle = { controller.windowWillEnterFullScreen(appKitPosts(NSWindow.willEnterFullScreenNotification)) }
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 1)
        #expect(window.yenNativeFullscreenTransitionPhase == .entering)
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 1)

        // A failed start leaves a normal window that can try again.
        controller.windowDidFailToEnterFullScreen(window)
        #expect(!window.yenIsEffectivelyFullscreen)
        #expect(window.titlebarSeparatorStyle == .automatic)
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 2)

        window.isSettledFullscreen = true
        controller.windowDidEnterFullScreen(appKitPosts(NSWindow.didEnterFullScreenNotification))
        #expect(window.yenNativeFullscreenTransitionPhase == .none)
        #expect(window.yenIsEffectivelyFullscreen)
        #expect(window.titlebarSeparatorStyle == .none)

        window.onToggle = { controller.windowWillExitFullScreen(appKitPosts(NSWindow.willExitFullScreenNotification)) }
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 3)
        #expect(window.yenNativeFullscreenTransitionPhase == .exiting)
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 3)

        // A failed exit leaves a fullscreen window that can try again.
        controller.windowDidFailToExitFullScreen(window)
        #expect(window.yenNativeFullscreenTransitionPhase == .none)
        #expect(window.yenIsEffectivelyFullscreen)
        #expect(window.titlebarSeparatorStyle == .none)
        controller.handleToggleFullscreenNotification(toggle)
        #expect(window.toggles == 4)

        window.isSettledFullscreen = false
        controller.windowDidExitFullScreen(appKitPosts(NSWindow.didExitFullScreenNotification))
        #expect(!window.yenIsEffectivelyFullscreen)
        #expect(window.titlebarSeparatorStyle == .automatic)
    }

    /// AppKit ignores the request while a sheet is open, and reports no failure.
    @Test func aRequestThatAppKitIgnoresLeavesTheWindowAsItWas() throws {
        let (controller, window) = try terminalWindow()
        defer { cleanup(window) }
        controller.toggleFullscreen(mode: .native)
        #expect(window.toggles == 1)
        #expect(!window.yenIsEffectivelyFullscreen)
        controller.toggleFullscreen(mode: .native)
        #expect(window.toggles == 2)

        window.isSettledFullscreen = true
        controller.toggleFullscreen(mode: .native)
        #expect(window.toggles == 3)
        #expect(!window.yenIsNativeFullscreenTransitioning)
    }

    /// Non-native full screen takes the title bar away and sends no window event, and the
    /// window's corners and outline follow the title bar.
    @Test func theWindowIsDrawnAgainWhenFullscreenChanges() throws {
        let (controller, window) = try terminalWindow()
        defer { cleanup(window) }
        controller.toggleFullscreen(mode: .native)
        var redraws = 0
        let subscription = controller.objectWillChange.sink { redraws += 1 }
        defer { subscription.cancel() }

        controller.fullscreenDidChange()
        #expect(redraws > 0)
    }

    /// Without this AppKit refuses a window that has no title bar.
    @Test func everyTerminalWindowMayGoFullscreen() throws {
        let nib = try #require(NSNib(nibNamed: "Terminal", bundle: Bundle(for: TerminalWindow.self)))
        let owner = NSWindowController(window: nil)
        try #require(nib.instantiate(withOwner: owner, topLevelObjects: nil))
        let window = try #require(owner.window as? TerminalWindow)
        #expect(window.collectionBehavior.contains(.fullScreenPrimary))
    }

    // CSI 8 t (`vt-window-resize-allowed`) reaches `resizeWindow`, whose upstream
    // guard checks only `fullscreenStyle?.isFullscreen`. During a native
    // transition the style mask has no `.fullScreen` yet, so without the YEN
    // guard a program could resize the window mid-animation.
    @Test func aProgramCannotResizeAWindowThatIsOrBecomesFullscreen() throws {
        let (controller, window) = try terminalWindow()
        defer { cleanup(window) }
        let surface = try #require(controller.surfaceTree.first)
        let size = NSSize(width: 640, height: 400)
        let frame = window.frame

        window.yenNativeFullscreenTransitionPhase = .entering
        #expect(!controller.resizeWindow(surface, to: size))

        window.yenNativeFullscreenTransitionPhase = .none
        window.isSettledFullscreen = true
        #expect(!controller.resizeWindow(surface, to: size))
        #expect(window.frame == frame)

        // Every other guard condition holds, so the refusals come from the fullscreen state alone.
        window.isSettledFullscreen = false
        #expect(controller.resizeWindow(surface, to: size))
    }

    /// The pane runs `sleep`: without a command it would run the login shell, and with persistent
    /// sessions on it would start one in the session folder of whoever runs the tests.
    private func terminalWindow() throws -> (TerminalController, FullscreenTestWindow) {
        let app = try #require(NSApp.delegate as? AppDelegate)
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 600"
        let controller = TerminalController(app.yen, withBaseConfig: config)
        KeptWindows.keep(controller)
        // The window that it replaces is never closed, and its view would keep the pane.
        controller.window?.contentView = nil
        let window = FullscreenTestWindow()
        controller.window = window
        return (controller, window)
    }

    private func cleanup(_ window: FullscreenTestWindow) {
        window.yenNativeFullscreenTransitionPhase = .none
        window.onToggle = {}
        window.isSettledFullscreen = false
        window.contentView = nil
        window.orderOut(nil)
    }
}

/// Counts the toggles AppKit would animate, and plays the fullscreen style mask,
/// which AppKit lets no one set outside a real transition.
private final class FullscreenTestWindow: NSWindow {
    var toggles = 0
    /// What AppKit does with an accepted request; it ignores the others.
    var onToggle: () -> Void = {}
    var isSettledFullscreen = false

    override var styleMask: NSWindow.StyleMask {
        get { isSettledFullscreen ? super.styleMask.union(.fullScreen) : super.styleMask }
        set { super.styleMask = newValue }
    }

    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
    }

    override func toggleFullScreen(_ sender: Any?) {
        toggles += 1
        onToggle()
    }
}
