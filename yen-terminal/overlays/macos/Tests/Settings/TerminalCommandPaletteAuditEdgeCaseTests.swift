import Foundation
import Testing
@testable import YEN

@MainActor
struct TerminalCommandPaletteAuditEdgeCaseTests {
    @Test func tabSidebarPaletteActionsDoNotSuppressTerminalRefocus() {
        #expect(
            !TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "workspace:toggle-tab-sidebar"
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "search:action:workspace:toggle-tab-sidebar"
            )
        )
    }
}
