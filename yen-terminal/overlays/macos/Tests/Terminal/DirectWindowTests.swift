#if DEBUG && YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

/// What the settings and actions of windows, tabs and splits do to the app's own windows with panes
/// on YEN's own engine. The test tool keeps every window transparent.
@MainActor
@Suite(.serialized)
struct DirectWindowTests {
    // A closed window that is gone can end the tool, as in the app's own test host.
    private static var retained: [NSWindowController] = []
    /// The delegate takes these two only when the app launches.
    private static let requests: Void = {
        for (name, selector) in [(YEN.Notification.yenNewTab, "yenNewTab:"), (YEN.Notification.yenNewWindow, "yenNewWindow:")] {
            NotificationCenter.default.addObserver(NSApp.delegate as Any, selector: Selector(selector), name: name, object: nil)
        }
    }()

    private let app: YEN.App

    init() throws {
        app = try #require((NSApp.delegate as? AppDelegate)?.yen)
        Self.requests
    }

    /// The panes that `body` makes run on YEN's own engine.
    private func directly<Result>(_ body: () throws -> Result) rethrows -> Result {
        UserDefaults.yen.set(true, forKey: YEN.DirectSurface.settingKey)
        defer { UserDefaults.yen.removeObject(forKey: YEN.DirectSurface.settingKey) }
        return try body()
    }

    /// The app reads its configuration file again with these lines in it, as a reload does.
    private func configure(_ lines: String = "") throws {
        let path = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        try Data("command = /bin/sleep 600\nconfirm-close-surface = false\n\(lines)\n".utf8).write(to: URL(fileURLWithPath: path))
        app.reloadConfig()
    }

    private func until(_ condition: () -> Bool) async -> Bool {
        let end = ContinuousClock.now + .seconds(20)
        while !condition() {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }

    private func open() async throws -> TerminalController {
        let controller = directly { TerminalController.newWindow(app) }
        Self.retained.append(controller)
        let window = try #require(controller.window)
        try #require(await until { window.isVisible && controller.focusedSurface?.window != nil })
        return controller
    }

    @discardableResult
    private func act(_ action: HostAction, in view: YEN.SurfaceView?) throws -> Bool {
        let pane = try #require(view?.surfaceModel as? YEN.DirectSurface)
        return directly { pane.panePerform(action) }
    }

    /// Where the pane is in its window, from the bottom left.
    private func place(_ view: YEN.SurfaceView) -> NSRect { view.convert(view.bounds, to: nil) }

    private func split(_ controller: TerminalController, _ direction: HostDirection = .right) async throws -> YEN.SurfaceView {
        let before = controller.surfaceTree.map(\.id)
        try act(.newSplit(direction), in: controller.focusedSurface)
        let pane = try #require(controller.surfaceTree.first { !before.contains($0.id) })
        try #require(await until { controller.focusedSurface === pane && pane.window?.firstResponder === pane })
        return pane
    }

    private func close(_ controller: TerminalController) {
        controller.window?.tabGroup?.windows.forEach { ($0.windowController as? TerminalController)?.window?.close() }
        controller.window?.close()
    }

    // MARK: Splits

    @Test(arguments: [HostDirection.right, .left, .down, .up])
    func aNewSplitOpensBesideItsPaneAndTakesTheKeys(_ direction: HostDirection) async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let old = try #require(controller.focusedSurface), whole = place(old)
        let new = try await split(controller, direction)
        #expect(new.surfaceModel is YEN.DirectSurface)
        let sideways = direction == .right || direction == .left
        #expect(await until {
            sideways ? place(old).width < whole.width * 0.55 && place(new).width < whole.width * 0.55
                : place(old).height < whole.height * 0.55 && place(new).height < whole.height * 0.55
        })
        switch direction {
        case .right: #expect(place(new).minX > place(old).maxX)
        case .left: #expect(place(new).maxX < place(old).minX)
        case .down: #expect(place(new).maxY < place(old).minY)
        case .up: #expect(place(new).minY > place(old).maxY)
        }
    }

    @Test func goToSplitMovesTheKeys() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface)
        let top = try await split(controller), bottom = try await split(controller, .down)
        // From the bottom right pane: each step and the pane that has the keys after it.
        for (focus, pane) in [(HostAction.Focus.toward(.up), top), (.toward(.left), left), (.next, top), (.next, bottom),
                              (.next, left), (.previous, bottom), (.previous, top), (.toward(.down), bottom)] {
            #expect(try act(.focusSplit(focus), in: controller.focusedSurface))
            #expect(await until { controller.focusedSurface === pane && pane.window?.firstResponder === pane }, "\(focus)")
        }
        // Nothing is below, so a `performable:` key goes to the program.
        #expect(try !act(.focusSplit(.toward(.down)), in: bottom))
    }

    @Test func resizeMovesTheDividerAndEqualizeBringsItBack() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        #expect(await until { abs(place(left).width - place(right).width) < 4 && place(left).width > 0 })
        let half = place(left).width
        // The amount counts against the panes without the gap between them, so it lands a little further.
        #expect(try act(.resizeSplit(.right, 100), in: right))
        #expect(await until { (98...106).contains(place(left).width - half) }, "\(place(left).width) from \(half)")
        #expect(try act(.resizeSplit(.left, 40), in: right))
        #expect(await until { (57...65).contains(place(left).width - half) }, "\(place(left).width) from \(half)")
        #expect(try act(.equalizeSplits, in: right))
        #expect(await until { abs(place(left).width - half) < 2 })
    }

    @Test(arguments: [("", false), ("split-preserve-zoom = navigation", true)])
    func aZoomedPaneFillsTheWindow(_ setting: String, _ stays: Bool) async throws {
        try configure(setting)
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), whole = place(left).width
        // A window with one pane has nothing to zoom.
        #expect(try !act(.toggleSplitZoom, in: left))
        let right = try await split(controller)
        #expect(await until { place(right).width < whole * 0.55 })
        #expect(try act(.toggleSplitZoom, in: right))
        #expect(await until { place(right).width > whole * 0.9 && left.window == nil })
        #expect(try act(.focusSplit(.previous), in: right))
        if stays {
            #expect(await until { left.window != nil && place(left).width > whole * 0.9 && right.window == nil })
            #expect(await until { controller.focusedSurface === left && left.window?.firstResponder === left })
            #expect(try act(.toggleSplitZoom, in: left))
        }
        #expect(await until { left.window != nil && right.window != nil && place(left).width < whole * 0.55 })
        #expect(await until { controller.focusedSurface === left && left.window?.firstResponder === left })
    }

    /// The window's own drawing without the panes' text, which Metal draws.
    private func color(_ controller: TerminalController, at point: NSPoint) throws -> NSColor {
        let view = try #require(controller.window?.contentView)
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        let scale = CGFloat(image.pixelsWide) / view.bounds.width
        let color = image.colorAt(x: Int(point.x * scale), y: Int((view.bounds.height - point.y) * scale))
        return try #require(color?.usingColorSpace(.sRGB))
    }

    @Test func anUnfocusedPaneIsVeiled() async throws {
        // Config.zig unfocused-split-opacity: 1 is a pane without a veil.
        for (fill, opacity) in [("ff0000", 0.4), ("0000ff", 0.7), ("0000ff", 1)] {
            try configure("unfocused-split-fill = #\(fill)\nunfocused-split-opacity = \(opacity)")
            let controller = try await open()
            defer { close(controller) }
            let left = try #require(controller.focusedSurface), right = try await split(controller)
            func middle(_ view: YEN.SurfaceView) throws -> NSColor {
                try color(controller, at: NSPoint(x: place(view).midX, y: place(view).midY))
            }
            #expect(await until { (try? middle(left).alphaComponent).map { abs($0 - (1 - opacity)) < 0.02 } == true }, "\(opacity)")
            let veil = try middle(left)
            if opacity < 1 { #expect(fill == "ff0000" ? veil.redComponent > 0.8 && veil.blueComponent < 0.4
                : veil.blueComponent > 0.8 && veil.redComponent < 0.4, "\(veil)") }
            #expect(try middle(right).alphaComponent == 0)
        }
    }

    /// Only the compact style draws the line; the other one leaves a gap.
    @Test func theLineBetweenPanesHasItsColor() async throws {
        let style = SettingsController.shared.paneStyle
        SettingsController.shared.paneStyle = .compact
        defer { SettingsController.shared.paneStyle = style }
        try configure("split-divider-color = #00ff00\nunfocused-split-opacity = 1")
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        func line() -> [NSColor] {
            stride(from: place(left).maxX - 2, through: place(right).minX + 2, by: 0.5).compactMap {
                try? color(controller, at: NSPoint(x: $0, y: place(left).midY))
            }.filter { $0.alphaComponent > 0.5 }
        }
        #expect(await until { !line().isEmpty })
        #expect(line().allSatisfy { $0.greenComponent > 0.8 && $0.redComponent < 0.6 && $0.blueComponent < 0.6 }, "\(line())")
    }

    @Test(arguments: [false, true]) func thePointerTakesTheKeysWhenItsSettingSaysSo(_ follows: Bool) async throws {
        try configure("focus-follows-mouse = \(follows)")
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        let window = try #require(controller.window)
        #expect(await until { place(left).width < 500 })
        // The tool never activates, so without this none of its windows is the key window.
        let method = try #require(class_getInstanceMethod(NSWindow.self, #selector(getter: NSWindow.isKeyWindow)))
        let isKey: @convention(block) (NSWindow) -> Bool = { $0 === window }
        let before = method_setImplementation(method, imp_implementationWithBlock(isKey))
        defer { method_setImplementation(method, before) }
        left.mouseMoved(with: try #require(NSEvent.mouseEvent(
            with: .mouseMoved, location: NSPoint(x: place(left).midX, y: place(left).midY), modifierFlags: [], timestamp: 1,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)))
        if follows { #expect(await until { controller.focusedSurface === left }) }
        else {
            try await Task.sleep(for: .milliseconds(300))
            #expect(controller.focusedSurface === right)
        }
    }

    // MARK: Tabs

    private func tab(_ controller: TerminalController) async throws -> TerminalController {
        let window = try #require(controller.window), before = window.tabGroup?.windows ?? [window]
        try act(.newTab, in: controller.focusedSurface)
        try #require(await until { (window.tabGroup?.windows.count ?? 1) == before.count + 1 })
        let new = try #require(window.tabGroup?.windows.first { !before.contains($0) }?.windowController as? TerminalController)
        Self.retained.append(new)
        try #require(await until { new.focusedSurface?.window === new.window })
        return new
    }

    /// Selects the tab at `index` with the action of its key.
    private func select(_ index: Int, in group: NSWindowTabGroup) async throws {
        let selected = try #require(group.selectedWindow?.windowController as? TerminalController)
        #expect(try act(.selectTab(.number(UInt(index + 1))), in: selected.focusedSurface))
        try #require(await until { group.windows.firstIndex { $0 === group.selectedWindow } == index })
    }

    private func order(_ controllers: [TerminalController], in group: NSWindowTabGroup) -> [Int] {
        group.windows.compactMap { window in controllers.firstIndex { $0.window === window } }
    }

    @Test(arguments: [("current", [0, 3, 1, 2]), ("end", [0, 1, 2, 3])])
    func aNewTabOpensWhereItsSettingSays(_ position: String, _ expected: [Int]) async throws {
        try configure("window-new-tab-position = \(position)")
        let first = try await open()
        defer { close(first) }
        let second = try await tab(first), third = try await tab(second)
        let group = try #require(first.window?.tabGroup)
        #expect(order([first, second, third], in: group) == [0, 1, 2])
        try await select(0, in: group)
        let fourth = try await tab(first)
        #expect(order([first, second, third, fourth], in: group) == expected)
        #expect(group.selectedWindow === fourth.window)
        #expect(fourth.focusedSurface?.surfaceModel is YEN.DirectSurface)
    }

    @Test func tabActionsSelectAndMoveTabs() async throws {
        try configure()
        let first = try await open()
        defer { close(first) }
        let second = try await tab(first), third = try await tab(second), all = [first, second, third]
        let group = try #require(first.window?.tabGroup)
        func selected() -> Int? { all.firstIndex { $0.window === group.selectedWindow } }
        for (tab, expected) in [(HostAction.Tab.next, 0), (.previous, 2), (.previous, 1), (.last, 2), (.number(1), 0), (.number(2), 1),
                                // src/input/Binding.zig goto_tab: a number past the end is the last tab.
                                (.number(9), 2)] {
            #expect(try act(.selectTab(tab), in: all[try #require(selected())].focusedSurface))
            #expect(await until { selected() == expected }, "\(tab)")
        }
        #expect(try act(.moveTab(-1), in: third.focusedSurface))
        #expect(await until { order(all, in: group) == [0, 2, 1] })
        #expect(try act(.moveTab(-9), in: third.focusedSurface))
        #expect(await until { order(all, in: group) == [2, 0, 1] }, "\(order(all, in: group))")
        #expect(selected() == 2)
        #expect(try act(.moveTabToNewWindow, in: third.focusedSurface))
        #expect(await until { order(all, in: group) == [0, 1] && third.window?.isVisible == true })
        // One tab has nowhere to go, so a `performable:` key goes to the program.
        #expect(try !act(.selectTab(.next), in: third.focusedSurface))
        third.window?.close()
    }

    @Test(arguments: [("left", 0), ("right", 2)])
    func aClosedTabGivesTheKeysToItsNeighbor(_ side: String, _ expected: Int) async throws {
        try configure("window-close-tab-focus = \(side)")
        let first = try await open()
        defer { close(first) }
        let second = try await tab(first), third = try await tab(second), all = [first, second, third]
        let group = try #require(first.window?.tabGroup)
        try await select(1, in: group)
        #expect(try act(.closeTab(.this), in: second.focusedSurface))
        #expect(await until { group.windows.count == 2 })
        #expect(await until { all[expected].window === group.selectedWindow })
        #expect(second.window?.isVisible != true)
    }

    @Test(arguments: [(HostAction.CloseTabs.other, [1]), (.right, [0, 1])])
    func closingTabsLeavesTheOthers(_ which: HostAction.CloseTabs, _ expected: [Int]) async throws {
        try configure()
        let first = try await open()
        defer { close(first) }
        let second = try await tab(first), third = try await tab(second), all = [first, second, third]
        let group = try #require(first.window?.tabGroup)
        try await select(1, in: group)
        #expect(try act(.closeTab(which), in: second.focusedSurface))
        #expect(await until { order(all, in: second.window?.tabGroup ?? group) == expected || (expected == [1] && second.window?.tabGroup == nil) })
        #expect(second.window?.isVisible == true)
        second.window?.close()
    }

    // MARK: Titles

    @Test func titlesReachTheWindowAndTheClipboard() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        #expect(try act(.setPaneTitle("pane words"), in: pane))
        #expect(await until { window.title == "pane words" }, "\(window.title)")
        #expect(try act(.copyTitle, in: pane))
        #expect(NSPasteboard.general.string(forType: .string) == "pane words")
        #expect(try act(.setTabTitle("tab words"), in: pane))
        #expect(await until { window.title == "tab words" })
        #expect(try act(.setTabTitle(""), in: pane))
        #expect(await until { window.title == "pane words" })
    }

    // MARK: Window colors

    @Test(arguments: [("dark\nbackground = #ffffff", NSAppearance.Name.darkAqua), ("light\nbackground = #000000", .aqua),
                      ("auto\nbackground = #ffffff", .aqua), ("auto\nbackground = #000000", .darkAqua)])
    func theWindowTakesItsTheme(_ setting: String, _ expected: NSAppearance.Name) async throws {
        try configure("macos-titlebar-style = native\nwindow-theme = \(setting)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(await until { window.appearance?.name == expected }, "\(String(describing: window.appearance?.name))")
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        defer { delegate.setAppearance(nil) }
        // The action wins over the setting until it gives the window back.
        let other: HostAction.WindowTheme = expected == .aqua ? .dark : .light
        #expect(try act(.setWindowTheme(other), in: controller.focusedSurface))
        #expect(window.appearance?.name == (expected == .aqua ? .darkAqua : .aqua))
        #expect(try act(.setWindowTheme(.system), in: controller.focusedSurface))
        #expect(window.appearance == nil)
        #expect(try act(.setWindowTheme(.config), in: controller.focusedSurface))
        #expect(window.appearance?.name == expected)
    }

    /// Config.zig window-theme: with these title bars the background decides.
    @Test(arguments: ["tabs", "transparent"]) func aTitleBarInTheBackgroundColorTakesItsTheme(_ style: String) async throws {
        for (background, theme, expected) in [("ffffff", "dark", NSAppearance.Name.aqua), ("000000", "light", .darkAqua)] {
            try configure("macos-titlebar-style = \(style)\nwindow-theme = \(theme)\nbackground = #\(background)")
            let controller = try await open()
            defer { close(controller) }
            #expect(await until { controller.window?.appearance?.name == expected })
        }
    }

    @Test func theTitleTakesItsFont() async throws {
        // Installed with macOS.
        let family = "Menlo"
        try #require(NSFontManager.shared.availableFontFamilies.contains(family))
        try configure("macos-titlebar-style = native\nwindow-title-font-family = \(family)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(try act(.setTabTitle("title words"), in: controller.focusedSurface))
        func labels(_ view: NSView) -> [NSTextField] { ((view as? NSTextField).map { [$0] } ?? []) + view.subviews.flatMap(labels) }
        let frame = try #require(window.contentView?.superview)
        #expect(await until { labels(frame).contains { $0.stringValue == "title words" && $0.font?.familyName == family } },
                "\(labels(frame).map { ($0.stringValue, $0.font?.familyName) })")
        #expect(window.tab.attributedTitle?.attribute(.font, at: 0, effectiveRange: nil).map { ($0 as? NSFont)?.familyName } == family)
    }

    @Test func aSeeThroughWindowTurnsOpaqueAndBack() async throws {
        try configure("background = #102030\nbackground-opacity = 0.5")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(await until { !window.isOpaque })
        #expect(try act(.toggleBackgroundOpacity, in: controller.focusedSurface))
        #expect(window.isOpaque)
        #expect(window.backgroundColor.alphaComponent == 1)
        #expect(try act(.toggleBackgroundOpacity, in: controller.focusedSurface))
        #expect(!window.isOpaque)
    }
}
#endif
