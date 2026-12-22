import AppKit

/// Owns the Settings window: it makes the window, remembers its frame, and
/// releases its views when it closes. It holds no settings.
///
/// `SettingsController` gives it the content to host and is told when a
/// window session ends.
@MainActor
final class SettingsWindowController: NSWindowController, NSWindowDelegate {
    /// Builds the content for a new window.
    var makeContentView: () -> NSView = { NSView() }
    /// Gives the title for a new window.
    var title: () -> String = { SettingsWindowFactory.defaultTitle }
    /// Runs while the window closes, before its views are released.
    var windowSessionWillEnd: () -> Void = {}

    /// The frame the window had when it last closed.
    private(set) var storedFrame: NSRect?

    init() {
        super.init(window: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// Makes a window when there is none, or when its content was released.
    /// Returns true when it made one.
    func ensureWindow() -> Bool {
        guard let existingWindow = window else {
            createWindow()
            return true
        }

        guard existingWindow.contentView != nil else {
            storedFrame = existingWindow.frame
            existingWindow.orderOut(nil)
            SettingsWindowFactory.releaseWindowGraph(existingWindow)
            window = nil
            createWindow()
            return true
        }

        return false
    }

    /// Brings the window forward and activates the app.
    ///
    /// The Settings content can refit a new window to its intrinsic height
    /// while it attaches, so a new window gets the stored frame again after it
    /// is ordered front. Reopen cycles then keep the user's last size.
    func bringToFront(restoringStoredFrame: Bool) {
        window?.makeKeyAndOrderFront(nil)
        if restoringStoredFrame, let storedFrame, let window {
            window.setFrame(storedFrame, display: false)
        }
        NSApp.activate()
    }

    /// The window opens on the display of the key window. With no key window it
    /// stays on the display it was last on, if that is still connected.
    private func createWindow() {
        let lastScreen = storedFrame.flatMap { last in
            NSScreen.screens.first { $0.frame.contains(NSPoint(x: last.midX, y: last.midY)) }
        }
        let visibleFrame = (NSApp.keyWindow?.screen ?? lastScreen ?? NSScreen.main)?.visibleFrame
        if let storedFrame, let visibleFrame {
            self.storedFrame = YENGeometryClamp.reopened(storedFrame, on: visibleFrame)
        }
        let window = SettingsWindowFactory.makeWindow(
            contentView: makeContentView(),
            lastFrame: storedFrame,
            visibleFrame: visibleFrame
        )
        // `NSHostingView` does not forward `NSWindowDelegate` to SwiftUI, so
        // this controller is the delegate and handles the close.
        window.delegate = self
        window.title = title()
        self.window = window
    }

    // MARK: - NSWindowDelegate

    func windowDidBecomeKey(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        SettingsWindowFactory.dimZoomButton(window)
    }

    func windowShouldZoom(_ window: NSWindow, toFrame newFrame: NSRect) -> Bool {
        false
    }

    func windowWillClose(_ notification: Notification) {
        let closingWindow = notification.object as? NSWindow ?? window
        windowSessionWillEnd()
        guard let closingWindow else { return }
        storedFrame = closingWindow.frame
        guard Self.releasesWindowGraphOnClose else { return }
        SettingsWindowFactory.releaseWindowGraph(closingWindow)
        if let currentWindow = window, currentWindow === closingWindow {
            window = nil
        }
    }

    @objc func cancel(_ sender: Any?) {
        window?.close()
    }

    private static var releasesWindowGraphOnClose: Bool {
#if DEBUG
        switch closeMemoryModeOverride {
        case .retainWindowGraph:
            return false
        case .releaseWindowGraph, .none:
            return true
        }
#else
        return true
#endif
    }

#if DEBUG
    /// What a close does with the window's views. The memory benchmark and the
    /// lifecycle tests compare the two.
    enum CloseMemoryMode {
        case releaseWindowGraph
        case retainWindowGraph
    }

    private static var closeMemoryModeOverride: CloseMemoryMode?

    static func _testSetCloseMemoryModeOverride(_ mode: CloseMemoryMode?) {
        closeMemoryModeOverride = mode
    }

    /// Drops the window and the stored frame without a close.
    func _testReset() {
        if let window {
            SettingsWindowFactory.releaseWindowGraph(window)
        }
        window = nil
        storedFrame = nil
    }
#endif
}
