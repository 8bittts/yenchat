import AppKit
import SwiftUI
@testable import YEN

/// The windows that the tests of every suite make. One that is gone can end the test host.
@MainActor
enum KeptWindows {
    private static var controllers: [NSWindowController] = []

    static func keep(_ controller: NSWindowController) { controllers.append(controller) }

    /// Ends their panes, because all processes of a Mac share 511 terminals.
    static func dropPanes(except controller: NSWindowController? = nil) {
        for case let old as BaseTerminalController in controllers where old !== controller && !old.surfaceTree.isEmpty {
            old.surfaceTree = .init()
            // This window outlives its panes, and SwiftUI holds the last one until the window shows another.
            if old is QuickTerminalController {
                old.window?.contentView = TerminalViewContainer { TerminalView(yen: old.yen, viewModel: old, delegate: old) }
            }
        }
    }
}
