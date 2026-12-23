import AppKit
import Sparkle
import SwiftUI
import Testing
@testable import YEN

/// The horizontal tab pill: the title at the system 13 pt medium size, the pane
/// count alone on the trailing side, and the same 12 pt inset at both ends.
/// AppKit's tab bar draws its own 11 pt regular title unless the tab carries one.
@MainActor
@Suite(.serialized)
struct WorkspaceTabPillTests {
    /// AppKit shows the new-tab button, which takes room from the tabs, only for a
    /// controller that answers it, as a terminal's does.
    private final class TabOwner: NSWindowController {
        override func newWindowForTab(_ sender: Any?) {}
    }

    private struct Tab {
        let owner: TabOwner
        let window: TitlebarTabsTahoeTerminalWindow
        let count: PaneTabIconAccessory
    }

    private static let edgeInset: CGFloat = 12

    private func makeTabs(_ titles: [String], counts: [Int]) throws -> [Tab] {
        let groupID = UUID().uuidString
        let nib = try #require(NSNib(nibNamed: "TerminalTabsTitlebarTahoe", bundle: Bundle(for: TerminalWindow.self)))
        let tabs = try zip(titles, counts).map { title, count in
            let owner = TabOwner(window: nil)
            var objects: NSArray?
            try #require(nib.instantiate(withOwner: owner, topLevelObjects: &objects))
            let window = try #require(owner.window as? TitlebarTabsTahoeTerminalWindow)
            window.isReleasedWhenClosed = false
            window.tabbingIdentifier = groupID
            window.title = title
            window.setContentSize(NSSize(width: 900, height: 400))
            let tab = Tab(owner: owner, window: window, count: PaneTabIconAccessory(rootView: PaneTabSplitCount(count: count)))
            try accessory(of: tab).install(tab.count, for: window)
            return tab
        }
        for tab in tabs.dropFirst() { tabs[0].window.addTabbedWindow(tab.window, ordered: .above) }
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

    /// The capsule once lay over the title of a window with one tab, and in a
    /// narrow window the selected tab lay over the capsule. It leads the titlebar
    /// where the tabs have room after it, and elsewhere the menu badge is the signal.
    @Test(arguments: [1, 2, 5], [CGFloat(320), 400, 440, 640, 900])
    func theUpdateCapsuleTouchesNoTitleAndNoTab(tabCount: Int, width: CGFloat) async throws {
        let titles = (1...tabCount).map { "~/Projects/number-\($0): make" }
        let tabs = try makeTabs(titles, counts: titles.map { _ in 1 })
        defer { tabs.forEach { $0.window.close() } }
        let selected = tabs[tabCount / 2]
        let updates = UpdateController()
        updates.settingsModel.show(.available, item: UpdateItemInfo(version: "2.001", date: nil, downloadBytes: nil, notes: nil))
        updates.settingsModel.windowOrTabOpened()
        #expect(updates.settingsModel.signalVisible)
        let status = try #require(UpdateTitlebarStatus(window: selected.window, controller: updates))
        let root = tabCount == 1 ? try #require(selected.window.contentView?.superview) : try await layOut(tabs, selecting: selected)
        selected.window.orderFront(nil)
        // The tab group gives its own size to the tab it selects.
        selected.window.setContentSize(NSSize(width: width, height: 200))

        func settle() async throws {
            for _ in 0..<4 {
                status.attach()
                try await Task.sleep(for: .milliseconds(40))
                root.layoutSubtreeIfNeeded()
            }
        }
        func frame(_ view: NSView) -> NSRect { view.convert(view.bounds, to: root) }
        func capsule(in view: NSView) -> NSView? {
            if view.isHidden { return nil }
            if String(describing: type(of: view)).contains("UpdateTab") { return view }
            return view.subviews.lazy.compactMap(capsule).first
        }

        try await settle()
        #expect(root.frame.width == width)
        let tabFrames = root.descendants(withClassName: "NSTabButton").map(frame).filter { $0.width > 0 }
        #expect(tabFrames.isEmpty == (tabCount == 1))
        #expect(tabFrames.allSatisfy { $0.maxX <= width }, "A tab ends outside the window: \(tabFrames)")
        if let capsule = capsule(in: root) {
            let known = frame(capsule)
            #expect(width > 320, "The capsule takes the room of the tabs at \(known)")
            #expect(known.maxX <= width)
            #expect(tabFrames.allSatisfy { $0.minX >= known.maxX }, "The tabs \(tabFrames) reach into the capsule \(known)")
            let title = selected.window.toolbar?.items.first { $0.itemIdentifier == .title }?.view
            if tabCount == 1, let title, title.window != nil {
                #expect(frame(title).minX >= known.maxX, "The title \(frame(title)) reaches into the capsule \(known)")
            }
        } else {
            #expect(width < 480, "A window with room for the capsule shows none")
        }

        updates.settingsModel.show(.idle, item: nil)
        try await settle()
        #expect(capsule(in: root) == nil, "The capsule stays after the update is gone")
    }

    /// AppKit gives the selected tab 120 pt and moves it over what stands before it, so
    /// the capsule must leave as soon as that tab, the new-tab button and the end of the
    /// tab beside it need its room.
    @Test(arguments: [UpdateStateKind.available, .downloading(fraction: 0.42), .ready], [false, true])
    func theUpdateCapsuleLeavesBeforeTheSelectedTabReachesIt(state: UpdateStateKind, hidesButtons: Bool) async throws {
        let tabs = try makeTabs(["~/Projects/atlas: make", "~/Projects/borealis: make"], counts: [1, 1])
        defer { tabs.forEach { $0.window.close() } }
        let window = tabs[1].window
        if hidesButtons {
            for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                window.standardWindowButton(button)?.isHidden = true
            }
        }
        let updates = UpdateController()
        updates.settingsModel.show(state, item: UpdateItemInfo(version: "2.001", date: nil, downloadBytes: nil, notes: nil))
        updates.settingsModel.windowOrTabOpened()
        let status = try #require(UpdateTitlebarStatus(window: window, controller: updates))
        let root = try await layOut(tabs, selecting: tabs[1])
        window.orderFront(nil)

        var shownAt: [CGFloat] = []
        for width in stride(from: CGFloat(480), through: 320, by: -8) {
            window.setContentSize(NSSize(width: width, height: 200))
            for _ in 0..<3 {
                status.attach()
                try await Task.sleep(for: .milliseconds(20))
                root.layoutSubtreeIfNeeded()
            }
            guard let capsule = window.titlebarAccessoryViewControllers.first(where: {
                String(describing: type(of: $0.view)).contains("UpdateTab")
            })?.view else { continue }
            shownAt.append(width)
            let known = capsule.convert(capsule.bounds, to: root)
            let starts = root.descendants(withClassName: "NSTabButton")
                .map { $0.convert($0.bounds, to: root) }.filter { $0.width > 0 }.map(\.minX).sorted()
            #expect(starts.count == 2)
            #expect(starts[0] >= known.maxX, "At \(width) pt a tab starts at \(starts[0]), the capsule is \(known)")
            let selected = try tabButton(titled: "~/Projects/borealis: make", in: root).button
            let selectedStart = selected.convert(selected.bounds, to: root).minX
            #expect(selectedStart - starts[0] >= 20, "At \(width) pt the selected tab at \(selectedStart) hides the one at \(starts[0])")
        }
        #expect(shownAt.first == 480, "A window with room for the capsule shows none")
    }

    /// Under a native titlebar the capsule hung to its lower edge and touched the
    /// tab bar below. Its middle belongs on the line of the window buttons.
    @Test func theUpdateCapsuleOfANativeTitlebarStandsClearOfItsEdges() async throws {
        let settings = try #require(AppDelegate.shared?.updateController.settingsModel)
        defer { settings.show(.idle, item: nil) }
        settings.show(.available, item: UpdateItemInfo(version: "2.001", date: nil, downloadBytes: nil, notes: nil))
        settings.windowOrTabOpened()
        let nib = try #require(NSNib(nibNamed: "Terminal", bundle: Bundle(for: TerminalWindow.self)))
        let owner = NSWindowController(window: nil)
        var objects: NSArray?
        try #require(nib.instantiate(withOwner: owner, topLevelObjects: &objects))
        let window = try #require(owner.window as? TerminalWindow)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.setContentSize(NSSize(width: 640, height: 200))
        window.orderFront(nil)
        try await Task.sleep(for: .milliseconds(200))

        let accessory = try #require(window.titlebarAccessoryViewControllers.first {
            String(describing: type(of: $0.view)).contains("UpdateAccessoryView")
        })
        let root = try #require(window.contentView?.superview)
        let text = accessory.view.convert(try inkOfText(in: accessory.view), to: root)
        let titlebar = window.contentLayoutRect.maxY...window.frame.height
        let middle = (titlebar.lowerBound + titlebar.upperBound) / 2
        // The text stands in the middle of the capsule, a little low for its descender.
        #expect(abs(text.midY - middle) <= 1.5, "The text \(text) in the titlebar \(titlebar)")
        #expect(text.midY - UpdatePill.height / 2 - titlebar.lowerBound >= 3, "The capsule reaches the tab bar")
    }

    /// The change to and from full screen ends after its last layout pass, so the
    /// capsule must follow the end itself.
    @Test func theUpdateCapsuleLeavesForFullScreenAndComesBack() async throws {
        let updates = try #require(AppDelegate.shared?.updateController)
        defer { updates.viewModel.state = .idle }
        updates.viewModel.state = .updateAvailable(.init(appcastItem: SUAppcastItem.empty(), reply: { _ in }))
        let window = try makeTabs(["Atlas"], counts: [1])[0].window
        defer { window.close() }
        window.contentView = TerminalViewContainer(terminalContentView: NSView())
        window.orderFront(nil)
        func shown() -> Bool {
            window.titlebarAccessoryViewControllers.contains { String(describing: type(of: $0.view)).contains("UpdateTab") }
        }
        try await Task.sleep(for: .milliseconds(200))
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        #expect(shown())
        try expectCapsuleInLine(of: window)

        window.yenNativeFullscreenTransitionPhase = .entering
        try await Task.sleep(for: .milliseconds(100))
        #expect(!shown(), "The capsule stays in a window that goes full screen")
        window.yenNativeFullscreenTransitionPhase = .none
        try await Task.sleep(for: .milliseconds(100))
        #expect(shown(), "The capsule does not come back after full screen")
        try expectCapsuleInLine(of: window)
    }

    /// AppKit's titlebar background draws a line at its lower edge, so YEN hides it.
    /// AppKit shows it again when the capsule joins an open window.
    @Test func theUpdateCapsuleBringsNoLineUnderTheTitlebar() async throws {
        let updates = try #require(AppDelegate.shared?.updateController)
        defer { updates.viewModel.state = .idle }
        updates.viewModel.state = .updateAvailable(.init(appcastItem: SUAppcastItem.empty(), reply: { _ in }))
        let window = try makeTabs(["Atlas"], counts: [1])[0].window
        defer { window.close() }
        window.contentView = TerminalViewContainer(terminalContentView: NSView())
        let background = try #require(window.contentView?.superview?.firstDescendant(withClassName: "NSTitlebarBackgroundView"))
        for (width, accessories) in [(CGFloat(340), 1), (600, 2), (340, 1), (600, 2)] {
            window.setContentSize(NSSize(width: width, height: 200))
            window.orderFront(nil)
            if width == 340 { window.syncAppearance(.init()) }
            for _ in 0..<3 {
                window.layoutIfNeeded()
                try await Task.sleep(for: .milliseconds(40))
            }
            #expect(window.titlebarAccessoryViewControllers.count == accessories)
            #expect(background.isHidden, "\(width)")
            #expect(background.layer?.isHidden == true, "\(width)")
        }
    }

    /// The capsule stands in the middle of the titlebar, as the window buttons do, and
    /// starts one button gap after them, its icon 10 pt inside it.
    private func expectCapsuleInLine(of window: NSWindow) throws {
        let root = try #require(window.contentView?.superview)
        root.layoutSubtreeIfNeeded()
        let capsule = try #require(window.titlebarAccessoryViewControllers.first {
            String(describing: type(of: $0.view)).contains("UpdateTab")
        }).view
        let ink = capsule.convert(try inkOfText(in: capsule), to: root)
        let zoom = try #require(window.standardWindowButton(.zoomButton))
        let button = zoom.convert(zoom.bounds, to: root)
        // The text stands a little low in the capsule for its descender.
        #expect(abs(ink.midY - button.midY) <= 1.5, "The capsule at \(ink) is not in line with the button \(button)")
        let start = button.maxX + 12 + 10
        #expect(abs(ink.minX - start) <= 1.5, "The capsule's icon starts at \(ink.minX), not \(start)")
    }

    /// The bounds of what `view` draws darker or lighter than nothing.
    private func inkOfText(in view: NSView) throws -> NSRect {
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        let scale = CGFloat(image.pixelsHigh) / view.bounds.height
        var rows = IndexSet(), columns = IndexSet()
        for y in 0..<image.pixelsHigh {
            for x in 0..<image.pixelsWide where (image.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.6 {
                rows.insert(y)
                columns.insert(x)
            }
        }
        let top = CGFloat(try #require(rows.first)) / scale, bottom = CGFloat(try #require(rows.last) + 1) / scale
        let left = CGFloat(try #require(columns.first)) / scale, right = CGFloat(try #require(columns.last) + 1) / scale
        let y = view.isFlipped ? top : view.bounds.height - bottom
        return NSRect(x: view.bounds.minX + left, y: view.bounds.minY + y, width: right - left, height: bottom - top)
    }
}
