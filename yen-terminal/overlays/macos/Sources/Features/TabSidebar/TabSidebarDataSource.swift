import Cocoa
import Combine
import SwiftUI

enum TabSidebarPresentationMode: String, CaseIterable {
    case transient
    case persistent
}

enum TabSidebarStatusTone: Equatable {
    case idle
    case running
    case success
    case warning
    case error
    case neutral

    var color: Color {
        switch self {
        case .idle:
            return .secondary
        case .running:
            return Color.selectionAccentText
        case .success:
            return Color(NSColor.systemGreen)
        case .warning:
            return Color(NSColor.systemOrange)
        case .error:
            return Color(NSColor.systemRed)
        case .neutral:
            return .primary
        }
    }
}

struct TabSidebarStatusSignal: Equatable {
    let summary: String
    let tone: TabSidebarStatusTone
}

struct TabSidebarItem: Identifiable, Equatable {
    let id: ObjectIdentifier
    /// Weak, because a rail off screen keeps its rows after a tab closes.
    weak var window: NSWindow?
    let title: String
    let shortcut: String?
    let color: TerminalTabColor
    let isSelected: Bool
    let cwdSummary: String?
    let gitSummary: String?
    let statusSummary: String?
    let statusTone: TabSidebarStatusTone
    /// Live or remote, from the tab's panes (`TabSessionState`); nil for an
    /// ordinary tab.
    var sessionState: TabSessionState? = nil
    /// Today's agent tokens in the tab's folder, while the token menu runs (`TokenProjectUsage`).
    var tokenSummary: String? = nil
    /// What the tab menu can close, by the rule of a title bar tab's menu.
    var hasOtherTabs = false
    var hasTabsToTheRight = false

    static func == (lhs: TabSidebarItem, rhs: TabSidebarItem) -> Bool {
        lhs.id == rhs.id &&
        lhs.window === rhs.window &&
        lhs.title == rhs.title &&
        lhs.shortcut == rhs.shortcut &&
        lhs.color == rhs.color &&
        lhs.isSelected == rhs.isSelected &&
        lhs.cwdSummary == rhs.cwdSummary &&
        lhs.gitSummary == rhs.gitSummary &&
        lhs.statusSummary == rhs.statusSummary &&
        lhs.statusTone == rhs.statusTone &&
        lhs.sessionState == rhs.sessionState &&
        lhs.tokenSummary == rhs.tokenSummary &&
        lhs.hasOtherTabs == rhs.hasOtherTabs &&
        lhs.hasTabsToTheRight == rhs.hasTabsToTheRight
    }
}

@MainActor
class TabSidebarDataSource: NSObject, ObservableObject {
    @Published var tabs: [TabSidebarItem] = []
    /// Collapsed in every new sidebar; discovers only while expanded and showing.
    let hostsSection = TabSidebarHostsSection()

    /// The terminal window this sidebar describes, for Hosts actions.
    var commandTargetWindow: NSWindow? { nil }

    func updateTabsIfNeeded(_ updatedTabs: [TabSidebarItem]) {
        guard tabs != updatedTabs else { return }
        tabs = updatedTabs
    }

    func switchToTab(_ window: NSWindow?) {
        window?.makeKeyAndOrderFront(nil)
    }

    func newTab() {}
}
