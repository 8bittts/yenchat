import AppKit
import Combine
import SwiftUI
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct TabSidebarBehaviorTests {
    // MARK: The floating panel

    @Test func transientPanelRestsFlushInsideTheWindowLeftEdge() {
        // Always inside the content area, even when the screen has room beside it.
        let content = NSRect(x: 500, y: 50, width: 900, height: 672)
        let frame = EdgeRevealPanelGeometry.restFrame(
            contentFrame: content,
            width: TabSidebarController.panelWidth
        )

        #expect(frame == NSRect(x: 500, y: 50, width: TabSidebarController.panelWidth, height: 672))
        #expect(EdgeRevealPanelGeometry.sharedWindowCorners(
            panelFrame: frame,
            windowFrame: NSRect(x: 500, y: 50, width: 900, height: 700)
        ) == [.layerMinXMinYCorner])
    }

    @Test func transientRevealParksContentOneFullWidthPastTheLeftEdge() {
        let reveal = EdgeRevealView()
        let width = TabSidebarController.panelWidth
        reveal.frame = NSRect(x: 0, y: 0, width: width, height: 700)
        let content = NSView()
        reveal.embed(content, extent: width)

        reveal.park()
        #expect(reveal.slideOffset == -width)
        #expect(content.frame.maxX == 0)
        #expect(reveal.alphaValue == 0)

        // Duration 0 (Reduce Motion) runs the same slide and lands flush.
        reveal.slide(.entering, duration: 0)
        reveal.layoutSubtreeIfNeeded()
        #expect(reveal.isRevealed)
        #expect(content.frame == NSRect(x: 0, y: 0, width: width, height: 700))
    }

    @Test func reduceMotionStopsThePanelAnimation() {
        #expect(SlidingUtilityPanel.animationDuration(configuredDuration: 0.35, reduceMotion: false) == 0.35)
        #expect(SlidingUtilityPanel.animationDuration(configuredDuration: 0.35, reduceMotion: true) == 0)
        #expect(SlidingUtilityPanel.animationDuration(configuredDuration: -1, reduceMotion: false) == 0)
    }

    @Test func sidebarHostingViewsUseAppKitOwnedFixedFrameSizing() {
        let model = TabSidebarController.shared
        let floating = TabSidebarHostingViewFactory.make(model: model, style: .floating)
        let docked = TabSidebarHostingViewFactory.make(model: model, style: .docked)
        let panel = TabSidebarPanel()
        panel.setFrame(NSRect(x: 0, y: 0, width: TabSidebarController.panelWidth, height: 700), display: false)
        panel.contentView = floating
        floating.layoutSubtreeIfNeeded()

        #expect(floating.sizingOptions.isEmpty)
        #expect(docked.sizingOptions.isEmpty)
        #expect(floating.frame.height == 700)
    }

    /// The Hosts section asks Tailscale and each Mac every 30 seconds while it
    /// counts as showing, so a panel that left the screen must stop it, also
    /// while the sidebar stays open logically.
    @Test func theFloatingPanelAndItsHostsShowOnlyOverATerminalWindow() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        settings.loadSidebar(.transient)
        let sidebar = TabSidebarController.shared
        let hosts = sidebar.hostsSection
        let panel = ReportedPanel()
        var active = true
        sidebar.appIsActive = { active }
        defer { sidebar.appIsActive = { NSApp.isActive } }
        sidebar.testingConfigureFloatingPanel(panel, visible: false)
        let terminal = try sleepingTerminal()
        defer { closeTerminal(terminal) }
        let otherTerminal = try sleepingTerminal()
        defer { closeTerminal(otherTerminal) }
        let window = try #require(terminal.window)
        let otherWindow = try #require(otherTerminal.window)
        func report(onScreen: Bool) {
            panel.onScreen = onScreen
            NotificationCenter.default.post(name: NSWindow.didChangeOcclusionStateNotification, object: panel)
        }
        func expectPanel(over anchor: NSWindow?, _ event: Comment) {
            #expect(sidebar.visible, event)
            #expect(panel.isVisible == (anchor != nil), event)
            #expect(hosts.isShowing == (anchor != nil), event)
            #expect(sidebar.tabs.compactMap(\.window) == [anchor].compactMap(\.self), event)
        }
        // Expanded, the section would start a real lookup.
        #expect(!hosts.isExpanded)

        // macOS reports the panel on screen some time after it is ordered in.
        window.orderFront(nil)
        sidebar.toggle(in: window)
        #expect(panel.isVisible)
        #expect(!hosts.isShowing)
        report(onScreen: true)
        sidebar.testingHandleWindowDidBecomeKey(window)
        expectPanel(over: window, "opened")

        sidebar.testingHandleWindowDidMiniaturize(window)
        expectPanel(over: nil, "its window is minimized")
        sidebar.testingHandleWindowDidBecomeKey(window)
        expectPanel(over: window, "its window is back")

        sidebar.testingHandleWindowDidBecomeKey(offScreenWindow(title: "Settings"))
        expectPanel(over: nil, "a window with no terminal is key")
        sidebar.testingHandleWindowDidBecomeKey(window)
        expectPanel(over: window, "its window is key again")

        window.yenNativeFullscreenTransitionPhase = .entering
        sidebar.testingHandleNativeFullscreenStateChange(window)
        expectPanel(over: nil, "its window enters full screen")
        window.yenNativeFullscreenTransitionPhase = .none
        sidebar.testingHandleNativeFullscreenStateChange(window)
        expectPanel(over: window, "its window left full screen")

        // The window the panel is over closes while the panel is hidden.
        window.yenNativeFullscreenTransitionPhase = .entering
        sidebar.testingHandleNativeFullscreenStateChange(window)
        sidebar.testingHandleClosingWindow(window, replacementWindow: otherWindow)
        expectPanel(over: otherWindow, "its window closed")

        report(onScreen: false)
        #expect(panel.isVisible)
        #expect(!hosts.isShowing, "another Space shows")
        report(onScreen: true)
        #expect(hosts.isShowing)

        active = false
        sidebar.testingHandleWindowDidBecomeKey(otherWindow)
        #expect(!hosts.isShowing, "another app is active")
        active = true
        sidebar.testingHandleWindowDidBecomeKey(otherWindow)
        #expect(hosts.isShowing)

        sidebar.toggle(in: otherWindow)
        #expect(!sidebar.visible)
        #expect(!panel.isVisible)
        #expect(!hosts.isShowing)
        window.yenNativeFullscreenTransitionPhase = .none
    }

    @Test func dockingTheSidebarClosesTheFloatingPanel() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        settings.loadSidebar(.transient)
        let sidebar = TabSidebarController.shared
        let panel = ReportedPanel()
        #expect(!sidebar.testingObservesWindows)
        panel.orderFront(nil)
        sidebar.testingConfigureFloatingPanel(panel, visible: true)
        #expect(sidebar.testingObservesWindows)

        settings.controller.tabSidebarPresentationMode = .persistent

        #expect(!panel.isVisible)
        #expect(sidebar.visible)
        #expect(TabSidebarController.persistentVisible)
        // Each docked rail observes its own window.
        #expect(!sidebar.testingObservesWindows)
    }

    // MARK: Keys

    @Test func toggleHotkeyReadsCharactersOnlyAfterTheModifierTest() {
        var reads = 0
        let characters: () -> String? = {
            reads += 1
            return "J"
        }
        for modifiers: NSEvent.ModifierFlags in [[], [.shift], [.command], [.command, .option, .shift], [.control, .shift]] {
            #expect(DisabledToggleHotkey.pressedKey(modifierFlags: modifiers, charactersIgnoringModifiers: characters) == nil)
        }
        #expect(reads == 0)
        #expect(DisabledToggleHotkey.pressedKey(modifierFlags: [.command, .shift], charactersIgnoringModifiers: characters) == "j")
        #expect(reads == 1)
    }

    @Test func toggleHotkeyMatchesCommandShiftB() {
        func toggles(_ key: String, _ modifiers: NSEvent.ModifierFlags) -> Bool {
            TabSidebarController.isToggleHotkey(charactersIgnoringModifiers: key, modifierFlags: modifiers)
        }
        #expect(toggles("b", [.command, .shift]))
        #expect(!toggles("b", [.command]))
        #expect(!toggles("j", [.command, .shift]))
    }

    @Test func escapeClosesThePanelUnlessATextFieldIsBeingEdited() {
        let editor = NSTextView()
        editor.isFieldEditor = true
        func closes(panel: NSResponder?, terminal: NSResponder?) -> Bool {
            TabSidebarController.shouldDismissTransientPanelForEscape(
                panelFirstResponder: panel, activeTerminalFirstResponder: terminal
            )
        }
        #expect(closes(panel: nil, terminal: nil))
        #expect(closes(panel: NSView(), terminal: NSView()))
        #expect(!closes(panel: editor, terminal: nil))
        #expect(!closes(panel: nil, terminal: editor))
    }

    // MARK: Rows

    @Test(arguments: [
        ("Repo", "Repo", nil, nil),
        ("Renamed", "Repo", nil, "Renamed"),
        ("Pinned", "Pinned", "Pinned", "Pinned"),
        ("", "Pinned", "Pinned", nil),
    ] as [(String, String, String?, String?)])
    func aRenameKeepsOnlyATitleTheUserTyped(draft: String, initial: String, override: String?, result: String?) {
        #expect(TabSidebarInlineRenameResolver.resolvedTitleOverride(
            draftTitle: draft, initialDraftTitle: initial, existingOverride: override
        ) == result)
    }

    @Test func aDockedRowRenamesInItsRailAndAFloatingRowInTheWindow() {
        let front = offScreenWindow()
        let other = offScreenWindow()
        front.addTabbedWindow(other, ordered: .above)
        front.tabGroup?.selectedWindow = front

        #expect(TabSidebarRenameInteraction.resolve(for: .docked) == .sidebarInline)
        #expect(TabSidebarRenameInteraction.resolve(for: .floating) == .nativeWindow)
        // Each tab has its own rail, so a switch would hide the row that holds the field.
        #expect(TabSidebarRenameInteraction.window(renaming: other, style: .docked) === front)
        #expect(TabSidebarRenameInteraction.window(renaming: front, style: .docked) === front)
        #expect(TabSidebarRenameInteraction.window(renaming: other, style: .floating) === other)
    }

    @Test func aRowTellsVoiceOverWhatItShows() {
        var tab = row(offScreenWindow(), title: "Repo", isSelected: true)
        tab.tokenSummary = "1.2M tokens"
        let shown = TabSidebarRowAccessibilityDescriptor(tab: tab, isEditingTitle: false)
        #expect(shown.label == "Repo, ~/src/yenchat, main, Building, 1.2M tokens, Command 3")
        #expect(shown.value == "Selected")
        #expect(shown.showsRenameAction)

        let edited = TabSidebarRowAccessibilityDescriptor(tab: tab, isEditingTitle: true)
        #expect(edited.value == "Editing title")
        #expect(!edited.showsRenameAction)

        #expect(TabSidebarColorControlAccessibilityDescriptor(color: .graphite).label == "Tab color: Graphite")
    }

    @Test func equalRowsAreNotPublishedAgain() {
        let source = TabSidebarDataSource()
        let window = offScreenWindow()
        var published = 0
        let subscription = source.objectWillChange.sink { published += 1 }
        defer { subscription.cancel() }

        source.updateTabsIfNeeded([row(window, title: "Repo", isSelected: true)])
        source.updateTabsIfNeeded([row(window, title: "Repo", isSelected: true)])
        #expect(published == 1)
        source.updateTabsIfNeeded([row(window, title: "Repo", isSelected: false)])
        #expect(published == 2)
    }

    // MARK: The docked rail

    @Test func theRailShowsOnlyInATerminalWindowWhileItIsOnDockedAndOpen() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let terminal = try sleepingTerminal()
        defer { closeTerminal(terminal) }
        let window = try #require(terminal.window)
        func shows(in window: NSWindow?) -> Bool { TabSidebarController.shouldShowDockedSidebar(in: window) }

        settings.loadSidebar(.persistent)
        #expect(shows(in: window))
        #expect(!shows(in: offScreenWindow()))
        #expect(!shows(in: nil))
        window.yenNativeFullscreenTransitionPhase = .entering
        #expect(!shows(in: window))
        window.yenNativeFullscreenTransitionPhase = .none
        #expect(!TabSidebarController.canShowDockedSidebar(
            windowControllerIsTerminal: true, isFullscreen: false, isMiniaturized: true
        ))

        settings.loadSidebar(.persistent, railOpen: false)
        #expect(!shows(in: window))
        settings.loadSidebar(.persistent, enabled: false)
        #expect(!shows(in: window))
        settings.loadSidebar(.transient)
        TabSidebarController.shared.testingConfigureFloatingPanel(ReportedPanel(), visible: true)
        #expect(!shows(in: window), "the floating panel is open")
    }

    @Test(arguments: [(520, 220, 300), (120, 0, 120)] as [(CGFloat, CGFloat, CGFloat)])
    func theRailWidensTheWindowIntoTheLeftSpaceFirst(x: CGFloat, wideX: CGFloat, shift: CGFloat) throws {
        let frame = NSRect(x: x, y: 80, width: 900, height: 700)
        let wide = try #require(DockedSidebarGeometry.expandedFrame(
            for: frame, visibleFrame: NSRect(x: 0, y: 0, width: 1600, height: 900), sidebarWidth: 300
        ))
        #expect(wide.frame == NSRect(x: wideX, y: 80, width: 1200, height: 700))
        #expect(wide.expansion == DockedSidebarWindowExpansion(widthDelta: 300, originShift: shift))
        #expect(DockedSidebarGeometry.contractedFrame(
            for: wide.frame, expansion: wide.expansion, minWidth: 400
        ) == frame)
    }

    @Test func theRailLeavesAWindowWithNoSpaceBesideItAlone() {
        let screen = NSRect(x: 0, y: 0, width: 1400, height: 900)
        #expect(DockedSidebarGeometry.expandedFrame(for: screen, visibleFrame: screen, sidebarWidth: 300) == nil)
    }

    @Test func theRailTakesItsWidthOnlyWhileItIsOpenOutsideFullScreen() async throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        settings.loadSidebar(.persistent)
        let container = railContainer()
        let window = offScreenWindow()
        defer { window.contentView = NSView() }
        func expectRail(_ isMounted: Bool, _ event: Comment) async throws {
            let width = isMounted ? 900 + TabSidebarController.panelWidth : 900
            try await waitUntil { container.intrinsicContentSize.width == width }
            #expect(container.intrinsicContentSize.width == width, event)
            #expect(container.subviews.count == (isMounted ? 2 : 1), event)
        }

        window.contentView = container
        try await expectRail(true, "the window opens")
        TabSidebarController.shared.toggle()
        try await expectRail(false, "closed")
        TabSidebarController.shared.toggle()
        try await expectRail(true, "open again")
        window.yenNativeFullscreenTransitionPhase = .entering
        try await expectRail(false, "enters full screen")
        window.yenNativeFullscreenTransitionPhase = .none
        try await expectRail(true, "left full screen")
    }

    @Test func openDockedSidebarLeavesAMovedWindowInPlace() async throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        settings.loadSidebar(.persistent)
        let screen = try #require(NSScreen.main?.visibleFrame)
        let container = railContainer()
        let window = CountingWindow(
            contentRect: NSRect(
                x: screen.minX + 60,
                y: screen.minY + 80,
                width: min(720, screen.width - TabSidebarController.panelWidth - 80),
                height: min(520, screen.height - 160)
            ),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        defer {
            window.orderOut(nil)
            window.contentView = NSView()
        }
        window.contentView = container
        window.orderFrontRegardless()
        // The window grows for the terminal first, and for the rail some turns later.
        try await waitUntil { window.frame.width == 900 + TabSidebarController.panelWidth }
        #expect(container.subviews.count == 2)

        let moved = window.frame.offsetBy(dx: 20, dy: 0)
        window.setFrame(moved, display: false)
        let changes = window.frameChanges
        for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification, NSWindow.didBecomeKeyNotification] {
            NotificationCenter.default.post(name: name, object: window)
        }
        try await Task.sleep(for: .milliseconds(200))

        #expect(window.frameChanges == changes)
        #expect(window.frame == moved)
    }

    /// How a docked rail leaves its window for a while.
    enum RailBreak: CaseIterable { case minimized, fullScreen, closedByTheUser }

    @Test(arguments: RailBreak.allCases)
    func anOpenHostsSectionSurvivesTheWindowsStateAndNotAClosedSidebar(reason: RailBreak) async throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        settings.loadSidebar(.persistent)
        let terminal = try sleepingTerminal()
        defer { closeTerminal(terminal) }
        let window = MinimizableWindow(contentRect: NSRect(x: -4000, y: -4000, width: 900, height: 700),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.windowController = terminal
        defer {
            window.contentView = NSView()
            window.windowController = nil
        }
        var rails: [DockedTabSidebarModel] = []
        window.contentView = TerminalViewContainer(
            terminalContentView: NSView(),
            dockedSidebarVisibility: { TabSidebarController.shouldShowDockedSidebar(in: $0) },
            dockedSidebarHostingViewFactory: { rails.append($0); return NSView() }
        )
        try await waitUntil { rails.count == 1 }
        try #require(rails.first).hostsSection.setExpanded(true)

        func leave(_ away: Bool) async throws {
            switch reason {
            case .minimized:
                window.minimized = away
                NotificationCenter.default.post(name: away ? NSWindow.didMiniaturizeNotification
                    : NSWindow.didDeminiaturizeNotification, object: window)
            case .fullScreen:
                window.yenNativeFullscreenTransitionPhase = away ? .entering : .none
                NotificationCenter.default.post(name: .yenNativeFullscreenTransitionDidChange, object: window)
            case .closedByTheUser:
                settings.loadSidebar(.persistent, railOpen: !away)
                NotificationCenter.default.post(name: .yenTabSidebarStateDidChange, object: nil)
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        try await leave(true)
        try await leave(false)

        let rail = try #require(rails.last)
        #expect(rail.hostsSection.isExpanded == (reason != .closedByTheUser))
        #expect(rails.count == (reason == .minimized ? 1 : 2), "a minimized window keeps its rail and its frame")
    }

    @Test func terminalViewContainerReattachesWindowScopedObserversAcrossWindowMoves() async throws {
        var updates = 0
        let container = TerminalViewContainer(dockedSidebarVisibility: { window in
            if window != nil { updates += 1 }
            return false
        }) {
            Text("Terminal").frame(width: 900, height: 700)
        }
        let first = offScreenWindow()
        let second = offScreenWindow()
        defer {
            first.contentView = NSView()
            second.contentView = NSView()
        }
        /// Whether the view hears that `window` is key. An earlier update runs first.
        func hears(_ window: NSWindow) async throws -> Bool {
            try await Task.sleep(for: .milliseconds(50))
            let before = updates
            NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
            try await Task.sleep(for: .milliseconds(50))
            return updates > before
        }

        first.contentView = container
        #expect(try await hears(first))
        first.contentView = NSView()
        #expect(try await !hears(first))
        second.contentView = container
        #expect(try await !hears(first))
        #expect(try await hears(second))
    }

    @Test func gitContextCachePolicyEvictsStaleEntriesAndCapsToNewest() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let interval: TimeInterval = 15
        // Eviction cutoff is referenceDate - 4× interval (= 60s): older entries are dropped.
        let retained = TabSidebarGitContextCachePolicy.retainedKeys(
            refreshDates: [
                "/fresh": now.addingTimeInterval(-10),
                "/edge": now.addingTimeInterval(-59),
                "/stale": now.addingTimeInterval(-61),
            ],
            referenceDate: now,
            refreshInterval: interval,
            maximumEntries: 128
        )
        #expect(retained == ["/fresh", "/edge"])

        // Cap: three fresh entries with maximumEntries = 2 keeps the two most-recently-refreshed.
        let capped = TabSidebarGitContextCachePolicy.retainedKeys(
            refreshDates: [
                "/old": now.addingTimeInterval(-30),
                "/mid": now.addingTimeInterval(-20),
                "/new": now.addingTimeInterval(-10),
            ],
            referenceDate: now,
            refreshInterval: interval,
            maximumEntries: 2
        )
        #expect(capped == ["/mid", "/new"])
    }

    // MARK: The list

    /// With more tabs than fit, the list shows the whole selected row, clear of the lines at
    /// its ends, at first, after each new selection and when that tab moves. A refresh, or a
    /// tab that closes elsewhere, leaves the list where a person scrolled it.
    @Test(arguments: [TabSidebarStyle.floating, .docked])
    func theListShowsTheSelectedTab(style: TabSidebarStyle) async throws {
        let tabs = (0..<12).map { _ in NSWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: true) }
        func rows(selecting selected: Int, title: String = "Tab", in order: [NSWindow]? = nil) -> [TabSidebarItem] {
            (order ?? tabs).map { row($0, title: title, isSelected: $0 === tabs[selected]) }
        }
        func show(_ rail: NSView, height: CGFloat) -> NSWindow {
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: TabSidebarController.panelWidth, height: height),
                styleMask: [.borderless], backing: .buffered, defer: false
            )
            window.isReleasedWhenClosed = false
            window.contentView = rail
            window.orderFront(nil)
            return window
        }

        let model = TabSidebarDataSource()
        model.tabs = rows(selecting: 11)
        let all = TabSidebarHostingViewFactory.make(model: model, style: style)
        let tall = show(all, height: 1000)
        defer { tall.close() }
        let whole = try await selectedRow(in: all)
        #expect(whole.count > 40)

        let rail = TabSidebarHostingViewFactory.make(model: model, style: style)
        let short = show(rail, height: 300)
        defer { short.close() }
        #expect(try await selectedRow(in: rail).count == whole.count, "The first view hides the selected tab")
        let list = try #require(rail.descendants(withClassName: "HostingScrollView").first as? NSScrollView)
        let clear = list.convert(list.bounds, to: rail).insetBy(dx: 0, dy: 5)
        for selected in [0, 7, 8, 2] {
            model.tabs = rows(selecting: selected)
            let row = try await selectedRow(in: rail)
            #expect(row.count == whole.count, "Tab \(selected + 1) is not in sight")
            #expect(CGFloat(row.first ?? 0) >= clear.minY && CGFloat(row.last ?? 0) <= clear.maxY,
                    "Tab \(selected + 1) touches a line at the end of the list: \(row.first ?? 0) to \(row.last ?? 0) in \(clear)")
        }

        list.contentView.scroll(to: NSPoint(x: 0, y: 400))
        list.reflectScrolledClipView(list.contentView)
        #expect(try await selectedRow(in: rail).isEmpty)
        model.tabs = rows(selecting: 2, title: "Renamed")
        #expect(try await selectedRow(in: rail).isEmpty, "A refresh moved the list")
        model.tabs = rows(selecting: 2, in: Array(tabs.dropFirst()))
        #expect(try await selectedRow(in: rail).isEmpty, "A tab that closed elsewhere moved the list")
        model.tabs = rows(selecting: 2, in: [tabs[2], tabs[1]] + tabs[3...])
        #expect(try await selectedRow(in: rail).count == whole.count, "The list did not follow the moved tab")
    }

    /// The rows of points that the selected tab's fill covers in the rail, read beside the
    /// tab's icon and below the heading. The New Tab button's fill is weaker.
    private func selectedRow(in rail: NSView) async throws -> [Int] {
        for _ in 0..<3 {
            rail.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(40))
        }
        let image = try #require(rail.bitmapImageRepForCachingDisplay(in: rail.bounds))
        rail.cacheDisplay(in: rail.bounds, to: image)
        let scale = CGFloat(image.pixelsWide) / rail.bounds.width
        func luminance(_ x: CGFloat, _ y: Int) -> Double {
            image.colorAt(x: Int(x * scale), y: Int(CGFloat(y) * scale))?.usingColorSpace(.sRGB)?.luminance ?? 0
        }
        return (48..<Int(rail.bounds.height)).filter { abs(luminance(YENDesignTokens.contentInset + 4, $0) - luminance(6, $0)) > 0.06 }
    }

    private func row(_ window: NSWindow, title: String, isSelected: Bool) -> TabSidebarItem {
        TabSidebarItem(
            id: ObjectIdentifier(window),
            window: window,
            title: title,
            shortcut: "3",
            color: .teal,
            isSelected: isSelected,
            cwdSummary: "~/src/yenchat",
            gitSummary: "main",
            statusSummary: "Building",
            statusTone: .running
        )
    }

    /// The view of a terminal window, with fixed sizes and in a plain window.
    private func railContainer() -> TerminalViewContainer {
        let terminal = FixedSizeView()
        terminal.size = NSSize(width: 900, height: 700)
        let rail = FixedSizeView()
        rail.size = NSSize(width: TabSidebarController.panelWidth, height: 700)
        return TerminalViewContainer(
            terminalContentView: terminal,
            dockedSidebarVisibility: { window in
                guard let window else { return false }
                let sidebar = TabSidebarController.shared
                return TabSidebarController.showsDockedSidebar(
                    enabled: sidebar.currentEnabled,
                    mode: sidebar.currentMode,
                    visible: sidebar.visible,
                    canShow: !window.yenIsEffectivelyFullscreen
                )
            },
            dockedSidebarHostingViewFactory: { _ in rail }
        )
    }

    /// A sidebar panel that never reaches the screen and reports what a test sets.
    private final class ReportedPanel: TabSidebarPanel {
        var onScreen = false
        private var orderedIn = false

        override var isVisible: Bool { orderedIn }
        override var occlusionState: NSWindow.OcclusionState { onScreen ? .visible : [] }
        override func orderFront(_ sender: Any?) { orderedIn = true }
        override func orderOut(_ sender: Any?) { orderedIn = false }
    }

    private final class FixedSizeView: NSView {
        var size = NSSize.zero
        override var intrinsicContentSize: NSSize { size }
    }

    private final class MinimizableWindow: NSWindow {
        var minimized = false
        override var isMiniaturized: Bool { minimized }
    }

    private final class CountingWindow: NSWindow {
        private(set) var frameChanges = 0

        override func setFrame(_ frameRect: NSRect, display flag: Bool) {
            frameChanges += 1
            super.setFrame(frameRect, display: flag)
        }
    }
}
