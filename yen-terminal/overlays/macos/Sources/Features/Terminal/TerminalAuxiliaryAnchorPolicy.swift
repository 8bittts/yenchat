import AppKit

enum TerminalAuxiliaryAnchorPolicy {
    nonisolated static func canAnchor(
        windowControllerIsTerminal: Bool,
        isQuickTerminal: Bool,
        isFullscreen: Bool,
        isMiniaturized: Bool,
        isVisible: Bool
    ) -> Bool {
        windowControllerIsTerminal && !isQuickTerminal && !isFullscreen && !isMiniaturized && isVisible
    }

    /// The terminal window the Scratchpad or the floating tab sidebar opens over.
    @MainActor
    static func activeWindow(excluding excludedWindow: NSWindow? = nil) -> NSWindow? {
        let windows = [NSApp.keyWindow, NSApp.mainWindow, TerminalController.preferredParent?.window].compactMap(\.self)
            + NSApp.orderedWindows
            + NSApp.windows
        return windows.first { window in
            window !== excludedWindow && canAnchor(
                windowControllerIsTerminal: window.windowController is TerminalController,
                isQuickTerminal: window is QuickTerminalWindow,
                isFullscreen: window.yenIsEffectivelyFullscreen,
                isMiniaturized: window.isMiniaturized,
                isVisible: window.isVisible
            )
        }
    }
}
