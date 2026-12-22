import AppKit
import SwiftUI
import Testing
@testable import YEN

/// The horizontal tab pill: the title at the system 13 pt medium size, the pane
/// count alone on the trailing side, and the same 12 pt inset at both ends.
/// AppKit's tab bar draws its own 11 pt regular title unless the tab carries one.
@MainActor
@Suite(.serialized)
struct WorkspaceTabPillTests {
    private struct Tab {
        let window: TitlebarTabsTahoeTerminalWindow
        let count: PaneTabIconAccessory
    }

    private static let edgeInset: CGFloat = 12

    private func makeTabs(_ titles: [String], counts: [Int]) throws -> [Tab] {
        let groupID = UUID().uuidString
        let nib = try #require(NSNib(nibNamed: "TerminalTabsTitlebarTahoe", bundle: Bundle(for: TerminalWindow.self)))
        let tabs = try zip(titles, counts).map { title, count in
            let owner = NSWindowController(window: nil)
            var objects: NSArray?
            try #require(nib.instantiate(withOwner: owner, topLevelObjects: &objects))
            let window = try #require(owner.window as? TitlebarTabsTahoeTerminalWindow)
            window.isReleasedWhenClosed = false
            window.tabbingIdentifier = groupID
            window.title = title
            window.setContentSize(NSSize(width: 900, height: 400))
            let tab = Tab(window: window, count: PaneTabIconAccessory(rootView: PaneTabSplitCount(count: count)))
            try accessory(of: tab).install(tab.count, for: window)
            return tab
        }
        tabs[0].window.addTabbedWindow(tabs[1].window, ordered: .above)
        return tabs
    }

    private func layOut(_ tabs: [Tab], selecting selected: Tab) async throws -> NSView {
        let group = try #require(selected.window.tabGroup)
        group.selectedWindow = selected.window
        selected.window.makeKeyAndOrderFront(nil)
        selected.window.setupTabBar()
        await Task.yield()
        let root = try #require(selected.window.contentView?.superview)
        root.layoutSubtreeIfNeeded()
        // A tab laid out under the pointer starts hovered, wherever the pointer of this Mac is.
        for tab in tabs { try accessory(of: tab).setHovered(false) }
        root.layoutSubtreeIfNeeded()
        return root
    }

    private func accessory(of tab: Tab) throws -> WorkspaceTabAccessory {
        try #require(tab.window.tab.accessoryView as? WorkspaceTabAccessory)
    }

    private func tabButton(titled title: String, in root: NSView) throws -> (button: NSView, label: NSTextField) {
        let labels = root.descendants(withClassName: "NSTextField").compactMap { $0 as? NSTextField }
        let label = try #require(labels.first { $0.stringValue == title && $0.firstSuperview(withClassName: "NSTabButton") != nil })
        let button = try #require(label.firstSuperview(withClassName: "NSTabButton"))
        return (button, label)
    }

    private func closeButton(in button: NSView) throws -> NSView {
        try #require(button.descendants(withClassName: "NSButton").first { $0.identifier?.rawValue == "_closeButton" })
    }

    @Test func theTitleUsesTheSystemThirteenPointMediumFace() async throws {
        let tabs = try makeTabs(["Atlas", "Studio"], counts: [1, 3])
        defer { tabs.forEach { $0.window.close() } }
        let root = try await layOut(tabs, selecting: tabs[1])
        for tab in tabs {
            let label = try tabButton(titled: tab.window.title, in: root).label
            let font = try #require(label.attributedStringValue.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
            #expect(font.pointSize == NSFont.systemFontSize, "Tab \(tab.window.title) draws at \(font.pointSize) pt")
            let weight = (font.fontDescriptor.object(forKey: .traits) as? [NSFontDescriptor.TraitKey: Any])?[.weight] as? CGFloat
            #expect(weight == NSFont.Weight.medium.rawValue, "Tab \(tab.window.title) weight \(String(describing: weight))")
        }
    }

    /// A split focus change runs the engine's appearance sync, which sets the
    /// window's titlebar font to nil and with it the tab's attributed title. The
    /// selected tab then drew AppKit's 11 pt default while its neighbors stayed
    /// at 13 pt, so the title changed size as focus moved between panes.
    @Test func theTitleKeepsItsFaceWhenTheEngineResetsTheTabTitle() async throws {
        let tabs = try makeTabs(["Atlas", "Studio"], counts: [2, 1])
        defer { tabs.forEach { $0.window.close() } }
        _ = try await layOut(tabs, selecting: tabs[0])
        // What the engine's appearance sync does on a focus change. No layout
        // pass follows it in the app, so nothing else restores the title.
        tabs[0].window.titlebarFont = nil
        let title = try #require(tabs[0].window.tab.attributedTitle, "The tab title is cleared after a focus change")
        let font = try #require(title.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
        #expect(font.pointSize == NSFont.systemFontSize, "The selected tab draws at \(font.pointSize) pt after a focus change")
    }

    @Test func theCountTrailsAtTheSameInsetAsTheTitleLeads() async throws {
        let tabs = try makeTabs(["Atlas", "Studio"], counts: [2, 3])
        defer { tabs.forEach { $0.window.close() } }
        let root = try await layOut(tabs, selecting: tabs[0])
        for tab in tabs {
            let (button, label) = try tabButton(titled: tab.window.title, in: root)
            let pill = button.convert(button.bounds, to: root)
            let title = try #require(label.superview).convert(try #require(label.superview).bounds, to: root)
            let count = tab.count.convert(tab.count.bounds, to: root)
            #expect(abs(title.minX - pill.minX - Self.edgeInset) <= 0.5, "Title leads at \(title.minX - pill.minX)")
            #expect(abs(pill.maxX - count.maxX - Self.edgeInset) <= 0.5, "Count trails at \(pill.maxX - count.maxX)")
            // The x takes no room until the pointer is over the tab.
            #expect(button.descendants(withClassName: "NSButton").allSatisfy { $0.identifier?.rawValue != "_closeButton" })
        }
    }

    @Test func hoveringShowsTheCloseButtonAfterTheCountWithItsGlyphAtTheSameInset() async throws {
        let tabs = try makeTabs(["Atlas", "Studio"], counts: [2, 3])
        defer { tabs.forEach { $0.window.close() } }
        var root = try await layOut(tabs, selecting: tabs[0])
        try accessory(of: tabs[1]).setHovered(true)
        root.layoutSubtreeIfNeeded()
        var (button, _) = try tabButton(titled: "Studio", in: root)
        var pill = button.convert(button.bounds, to: root)
        let close = try closeButton(in: button)
        let closeFrame = close.convert(close.bounds, to: root)
        let count = tabs[1].count.convert(tabs[1].count.bounds, to: root)
        #expect(close.frame.width > 0, "The x has its slot while the pointer is over the tab")
        let inset = WorkspaceTabAccessory.closeTrailingInset
        #expect(abs(pill.maxX - closeFrame.maxX - inset) <= 0.5, "Close ends at \(pill.maxX - closeFrame.maxX)")
        #expect(count.maxX < closeFrame.minX, "Count \(count) comes before the close button \(closeFrame)")

        try accessory(of: tabs[1]).setHovered(false)
        root = try await layOut(tabs, selecting: tabs[0])
        (button, _) = try tabButton(titled: "Studio", in: root)
        pill = button.convert(button.bounds, to: root)
        let restored = tabs[1].count.convert(tabs[1].count.bounds, to: root)
        #expect(abs(pill.maxX - restored.maxX - Self.edgeInset) <= 0.5, "Count trails at \(pill.maxX - restored.maxX)")
    }

    @Test func holdingCommandSwapsTheCountForTheShortcut() async throws {
        let tabs = try makeTabs(["Atlas", "Studio"], counts: [2, 2])
        defer {
            TabShortcutReveal.shared.update([])
            tabs.forEach { $0.window.close() }
        }
        tabs[0].window.keyEquivalent = "⌘1"
        tabs[1].window.keyEquivalent = "⌘2"
        for selected in tabs {
            let root = try await layOut(tabs, selecting: selected)
            let tabBar = try #require(selected.window.tabBarView)
            let close = try #require(selected.window.standardWindowButton(.closeButton))
            let track = tabBar.convert(tabBar.bounds, to: root)
            let trafficLight = close.convert(close.bounds, to: root)
            #expect(abs(track.midY - trafficLight.midY) <= 1, "Tab bar \(track) and close button \(trafficLight)")

            let labels = root.descendants(withClassName: "NSTextField").compactMap { $0 as? NSTextField }
            let shortcuts = try ["⌘1", "⌘2"].map { key in try #require(labels.first { $0.stringValue.hasPrefix(key) }) }
            for (tab, shortcut) in zip(tabs, shortcuts) {
                let label = try tabButton(titled: tab.window.title, in: root).label
                #expect(tab.count.window === label.window)
                #expect(!tab.count.isHidden && shortcut.isHidden, "Tab \(tab.window.title) shows its count")
                let title = label.convert(label.bounds, to: root)
                let count = tab.count.convert(tab.count.bounds, to: root)
                #expect(title.maxX < count.minX, "Title \(title), count \(count), tab \(tab.window.title)")
                #expect(label.textColor == (tab.window === selected.window ? .labelColor : .secondaryLabelColor))
            }

            TabShortcutReveal.shared.update(.command)
            root.layoutSubtreeIfNeeded()
            #expect(tabs.allSatisfy(\.count.isHidden) && shortcuts.allSatisfy { !$0.isHidden })
            TabShortcutReveal.shared.update([.command, .shift])
            #expect(!TabShortcutReveal.shared.isRevealed, "Another modifier hides the shortcuts")
            TabShortcutReveal.shared.update([])
            #expect(tabs.allSatisfy { !$0.count.isHidden })
        }
    }

    @Test func aOnePaneTabShowsNoCount() {
        let host = PaneTabIconAccessory(rootView: PaneTabSplitCount(count: 1))
        #expect(!host.showsCount)
        host.rootView = PaneTabSplitCount(count: 3)
        #expect(host.showsCount)
    }
}
