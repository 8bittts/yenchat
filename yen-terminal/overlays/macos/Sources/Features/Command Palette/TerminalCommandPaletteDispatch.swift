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
        let snapshot = DictationPasteboardSnapshot.capture(from: pasteboard)

        pasteboard.clearContents()
        pasteboard.setString(command, forType: .string)
        // changeCount right after we wrote the command; only restore if nothing else
        // (a newer copy, or the paste path) claimed the pasteboard in the interim, so
        // the restore never clobbers the user's newer clipboard.
        let expectedChangeCount = pasteboard.changeCount
        surfaceView.paste(nil)

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            guard DictationClipboardRestorePolicy.shouldRestorePasteboard(
                currentChangeCount: pasteboard.changeCount,
                expectedChangeCount: expectedChangeCount
            ) else { return }
            snapshot.restore(to: pasteboard)
        }
    }
}
