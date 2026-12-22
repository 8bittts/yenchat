// YEN Overlay: command palette terminal dispatch and pasteboard insertion helpers.

import AppKit
import SwiftUI
import YENKit

extension TerminalCommandPaletteView {
    func launchFileBrowser() {
        _ = TerminalSurfaceCommandLauncher.dispatch(
            command: TerminalSurfaceCommandLauncher.fileBrowserCommand,
            to: surfaceView
        )
    }

    func sendTerminalCommand(_ command: String) {
        _ = TerminalSurfaceCommandLauncher.dispatch(command: command, to: surfaceView)
    }

    /// Type `command` at the surface's prompt through a paste, without
    /// running it, then put the user's clipboard back. Shared with the tab
    /// sidebar's Hosts rows.
    static func insertCommand(_ command: String, into surfaceView: YEN.SurfaceView) {
        let pasteboard = NSPasteboard.general
        let restore = ClipboardRestoreScheduler.shared
        let userClipboard = restore.userClipboard(on: pasteboard)
        pasteboard.clearContents()
        pasteboard.setString(command, forType: .string)
        // A newer user copy must win over the delayed restore, also one made during the paste.
        let changeCount = pasteboard.changeCount
        surfaceView.paste(nil)
        restore.scheduleRestore(of: userClipboard, to: pasteboard, changeCount: changeCount)
    }
}
