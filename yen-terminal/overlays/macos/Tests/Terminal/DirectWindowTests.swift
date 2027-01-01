#if YEN_VT_DEBUG
import AppKit
import Sparkle
import SwiftUI
import Testing
import YENKit
import YenVT
@testable import YEN

/// What the settings and actions of windows, tabs and splits do to the app's own windows with panes
/// on YEN's own engine. The test tool keeps every window transparent.
@MainActor
@Suite(.serialized)
struct DirectWindowTests: DirectAppTests {
    let app: YEN.App

    init() throws { app = try Self.testedApp() }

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

    /// A new split must keep the first pane's scroll view. Rebuilding that view is work before `login` starts.
    @Test func aNewSplitKeepsTheFirstPaneScrollView() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let first = try #require(controller.focusedSurface)
        #expect(await until { scrollHost(of: first) != nil })
        let host = try #require(scrollHost(of: first))
        _ = try await split(controller)
        #expect(scrollHost(of: first) === host)
        #expect(first.window === controller.window)
    }

    private func scrollHost(of surface: NSView) -> SurfaceScrollView? {
        var view: NSView? = surface
        while let current = view {
            if let host = current as? SurfaceScrollView { return host }
            view = current.superview
        }
        return nil
    }

    @Test func movingASplitKeepsBothNeighborsScrollViews() async throws {
        try configure()
        let source = try await open()
        defer { close(source) }
        let left = try #require(source.focusedSurface)
        let pane = try await split(source)
        let destination = try await open()
        defer { close(destination) }
        let anchor = try #require(destination.focusedSurface)
        let leftHost = try #require(scrollHost(of: left))
        let anchorHost = try #require(scrollHost(of: anchor))
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(await until { surface.ttyName != nil })
        let tty = try #require(surface.ttyName)
        destination.performSplitAction(.drop(.init(payload: pane, destination: anchor, zone: .right)))
        try #require(await until { pane.window === destination.window && pane.window?.firstResponder === pane })
        #expect(source.surfaceTree.count == 1 && destination.surfaceTree.count == 2)
        #expect(BaseTerminalController.controller(owning: pane) === destination)
        #expect(pane.surfaceModel as? YEN.DirectSurface === surface && surface.ttyName == tty && !pane.processExited)
        #expect(left.window === source.window && scrollHost(of: left) === leftHost)
        #expect(anchor.window === destination.window && scrollHost(of: anchor) === anchorHost)
        #expect(scrollHost(of: pane)?.window === destination.window)
        let mounted = [source, destination].flatMap { views($0.window?.contentView) }
        #expect(mounted.count { $0 is SurfaceScrollView } == 3)
    }

    @Test func aClosedWindowCannotResizeItsLastPaneAfterAMove() async throws {
        try configure()
        let source = try await open(), destination = try await open()
        defer { close(destination); close(source) }
        let pane = try #require(source.focusedSurface), anchor = try #require(destination.focusedSurface)
        let old = try #require(scrollHost(of: pane))
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        destination.performSplitAction(.drop(.init(payload: pane, destination: anchor, zone: .right)))
        try #require(await until {
            pane.window === destination.window && pane.frame.width > 0 && pane.frame.width < old.bounds.width
        })
        try #require(old.window == nil && source.window?.isVisible != true)
        let frame = pane.frame
        let grid = try #require(surface.host.gridSize)
        old.needsLayout = true
        old.layoutSubtreeIfNeeded()
        #expect(pane.frame == frame)
        #expect(surface.host.gridSize?.columns == grid.columns)
        #expect(surface.host.gridSize?.rows == grid.rows)
    }

    @Test func clearingUndoReleasesTheClosedSplitAndItsScrollViews() async throws {
        try configure("undo-timeout = 1h")
        try #require(await until { openTerminals() == 0 })
        let controller = try await open()
        defer { close(controller) }
        let first = try #require(controller.focusedSurface)
        let manager = try #require(controller.undoManager)
        weak var closed: YEN.SurfaceView?
        weak var initial: SurfaceScrollView?
        weak var restored: SurfaceScrollView?
        do {
            let pane = try await split(controller)
            try #require(await until { openTerminals() == 2 })
            closed = pane
            initial = scrollHost(of: pane)
            try #require(initial != nil)
            try #require(try act(.closePane, in: pane))
            try #require(await until { pane.window == nil && controller.focusedSurface === first })
            try #require(try act(.undo, in: first))
            try #require(await until { pane.window === controller.window && controller.surfaceTree.count == 2 })
            restored = scrollHost(of: pane)
            try #require(restored != nil)
            try #require(try act(.redo, in: first))
            try #require(await until { pane.window == nil && controller.surfaceTree.count == 1 })
        }
        try #require(await until { manager.groupingLevel == 0 })
        try #require(closed != nil && openTerminals() == 2)
        manager.removeAllActions()
        #expect(await until { closed == nil && initial == nil && restored == nil && openTerminals() == 1 })
        #expect(first.window === controller.window)
    }

    /// The person checks take for a pane each text area with this help below a window (`terminals` in
    /// `scripts/rebuild/lib/person-copy.ts`), and AppKit answers their requests with these methods.
    @Test func aPersonCheckFindsAndReadsThePanes() async throws {
        func ask(_ element: Any, _ selector: Selector) -> Any? {
            guard let element = element as? NSObject, element.responds(to: selector) else { return nil }
            return element.perform(selector)?.takeUnretainedValue()
        }
        func below(_ element: Any, _ depth: Int = 0) -> [Any] {
            let children = ask(element, #selector(NSAccessibilityProtocol.accessibilityChildren)) as? [Any] ?? []
            // `walk` in `person-ax.swift` stops there.
            return [element] + (depth < 45 ? children.flatMap { below($0, depth + 1) } : [])
        }
        try configure(#"command = /bin/sh -c 'printf "\e[H\e[2J\e[3Jfirst line\nlast line"; sleep 600'"#)
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        for pane in [left, right] {
            try #require(await until { pane.surfaceModel?.contents(visibleOnly: false).contains("last line") == true })
        }
        try #require(right.surfaceModel?.perform(action: "select_all") == true)

        try await asAccessibilityClient {
            let window = try #require(controller.window)
            let found = below(window).filter {
                ask($0, #selector(NSAccessibilityProtocol.accessibilityRole)) as? String == NSAccessibility.Role.textArea.rawValue
                    && ask($0, #selector(NSAccessibilityProtocol.accessibilityHelp)) as? String == "Terminal content area"
            }.compactMap { $0 as? NSView }.sorted { $0.accessibilityFrame().minX < $1.accessibilityFrame().minX }
            #expect(found == [left, right])
            #expect(found.map { $0.accessibilityValue() as? String } == ["first line\nlast line", "first line\nlast line"])
            #expect(found.map { $0.accessibilitySelectedText() ?? "" } == ["", "first line\nlast line"])
            for pane in found {
                #expect(pane.accessibilityFrame() == window.convertToScreen(pane.convert(pane.bounds, to: nil)))
                #expect(pane.accessibilityFrame().height > 0)
            }
        }
    }

    @Test(arguments: [0, 8])
    func closingANeighborDuringASplitLeavesTheKeysInTheNewPane(_ delay: Int) async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface)
        let right = try await split(controller)
        try #require(try act(.newSplit(.down), in: right))
        let bottom = try #require(controller.surfaceTree.first { $0 !== left && $0 !== right })
        if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
        controller.closeSurface(left, withConfirmation: false)
        try #require(await until { bottom.window != nil && left.window == nil })
        try await Task.sleep(for: .seconds(1))
        let selected = controller.focusedSurface === bottom
        let receivesKeys = bottom.window?.firstResponder === bottom
        #expect(selected)
        #expect(receivesKeys)
    }

    @Test func undoingSplitCloseDeliversTheNextKeyToOnePane() async throws {
        try configure("command = /bin/sh -c 'stty raw -echo; printf READY; exec cat -v'")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        let left = try #require(controller.focusedSurface)
        let right = try await split(controller)
        func output(_ view: YEN.SurfaceView) -> String {
            view.surfaceModel?.contents(visibleOnly: true) ?? ""
        }
        try #require(await until { output(left).contains("READY") && output(right).contains("READY") })
        window.sendEvent(try press("a", 0, []))
        try #require(await until { output(right).contains("READYa") })
        try #require(try act(.closePane, in: right))
        try #require(await until { right.window == nil && window.firstResponder === left })
        try #require(try act(.undo, in: left))
        try #require(await until { right.window === window && left.window === window })
        try #require(await until { window.firstResponder === left || window.firstResponder === right })
        let target = try #require(window.firstResponder as? YEN.SurfaceView)
        let neighbor = target === left ? right : left
        window.sendEvent(try press("d", 2, []))
        #expect(await until { output(target).contains(target === left ? "READYd" : "READYad") })
        #expect(!output(neighbor).contains("d"))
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
        // The app tries again until the zoomed pane has the keys, and a late try would take them from the next pane.
        #expect(await until { controller.focusedSurface === right && right.window?.firstResponder === right })
        #expect(try act(.focusSplit(.previous), in: right))
        if stays {
            #expect(await until { left.window != nil && place(left).width > whole * 0.9 && right.window == nil })
            #expect(await until { controller.focusedSurface === left && left.window?.firstResponder === left })
            #expect(try act(.toggleSplitZoom, in: left))
        }
        #expect(await until { left.window != nil && right.window != nil && place(left).width < whole * 0.55 })
        #expect(await until { controller.focusedSurface === left && left.window?.firstResponder === left })
    }

    /// A pane that a zoom hides has no window. A request for it tries again after 50, 150, 350 and 750 ms, so
    /// after 170 ms the next try is still to come.
    @Test func aLateFocusRequestLeavesTheKeysWhereANewerOnePutThem() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        #expect(try act(.toggleSplitZoom, in: left))
        #expect(await until { right.window == nil && left.window?.firstResponder === left })
        YEN.moveFocus(to: right)
        try await Task.sleep(for: .milliseconds(170))
        #expect(try act(.toggleSplitZoom, in: left))
        #expect(await until { right.window != nil })
        try await Task.sleep(for: .seconds(1))
        #expect(controller.focusedSurface === left && left.window?.firstResponder === left)
    }

    /// The newer request is for a pane that stays hidden, so it cannot take the keys and the older one must.
    @Test func aRequestForAHiddenPaneLeavesTheKeysToTheVisibleOne() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface), right = try await split(controller)
        #expect(try act(.toggleSplitZoom, in: right))
        #expect(await until { left.window == nil && right.window?.firstResponder === right })
        YEN.moveFocus(to: left)
        try await Task.sleep(for: .milliseconds(170))
        let root = try #require(controller.surfaceTree.root)
        controller.surfaceTree = SplitTree(root: root, zoomed: root.node(view: left))
        YEN.moveFocus(to: right)
        #expect(await until { left.window?.firstResponder === left && right.window == nil })
        try await Task.sleep(for: .seconds(1))
        #expect(controller.focusedSurface === left && left.window?.firstResponder === left)
    }

    /// Through the app's own window, where `InspectableSurface` picks the inspector of the pane's engine.
    @Test func theInspectorActionShowsThePanelsOfADirectPane() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface), content = try #require(controller.window?.contentView)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface), height = place(pane).height
        await asAccessibilityClient {
            #expect(!spoken(in: content).contains { $0.hasPrefix("Event Mode, ") })
            #expect(surface.perform(action: "inspector:show"))
            #expect(await until { spoken(in: content).contains("Event Mode, none") }, "\(spoken(in: content))")
            #expect(!views(content).contains { $0 is YEN.InspectorView })
            #expect(place(pane).height < height * 0.6)
            #expect(surface.perform(action: "inspector:hide"))
            #expect(await until { !spoken(in: content).contains { $0.hasPrefix("Event Mode, ") } && place(pane).height == height })
        }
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
        let isKey: @convention(block) (NSWindow) -> Bool = { $0 === window }
        let restore = try replace(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), isKey)
        defer { restore() }
        left.mouseMoved(with: try #require(NSEvent.mouseEvent(
            with: .mouseMoved, location: NSPoint(x: place(left).midX, y: place(left).midY), modifierFlags: [], timestamp: 1,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)))
        if follows { #expect(await until { controller.focusedSurface === left }) }
        else {
            try await Task.sleep(for: .milliseconds(300))
            #expect(controller.focusedSurface === right)
        }
    }

    // MARK: Find

    /// The key as the keyboard sends it. AppKit gives it to the views of the key window and then to the menu.
    private func press(_ code: CGKeyCode, _ mods: CGEventFlags, _ window: NSWindow, _ menu: NSMenu) throws -> String? {
        let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
        key.flags = mods
        let event = try #require(NSEvent(cgEvent: key))
        if window.performKeyEquivalent(with: event) { return "pane" }
        return menu.performKeyEquivalent(with: event) ? "menu" : nil
    }

    /// Config.zig: Command-G, Shift-Command-G and Shift-Command-F are `performable:`, so a pane without a search leaves them
    /// to its program. The engine then gives the menu no key, and the search field had none.
    @Test func theFindKeysWorkInTheSearchFieldAndStayWithTheProgramWithoutASearch() async throws {
        let delegate = try #require(NSApp.delegate as? AppDelegate), menu = NSMenu()
        let items = ["menuFindNext": "findNext:", "menuFindPrevious": "findPrevious:", "menuHideFindBar": "findHide:"]
        for (outlet, action) in items {
            delegate.setValue(menu.addItem(withTitle: outlet, action: Selector(action), keyEquivalent: ""), forKey: outlet)
        }
        defer { items.keys.forEach { delegate.setValue(nil, forKey: $0) } }
        // The program asks for the Kitty protocol, which has a code for the Command key.
        try configure(#"command = /bin/sh -c 'stty raw -echo; printf "\033[>1ucat cat cat READY"; exec cat -v'"#)
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        let keyWindow: @convention(block) (NSApplication) -> NSWindow? = { _ in window }
        let isKey: @convention(block) (NSWindow) -> Bool = { $0 === window }
        let restore = [try replace(NSApplication.self, #selector(getter: NSApplication.keyWindow), keyWindow),
                       try replace(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), isKey)]
        defer { restore.forEach { $0() } }
        #expect(await until { surface.contents(visibleOnly: true).contains("READY") })
        #expect(await until { menu.items.allSatisfy { !$0.keyEquivalent.isEmpty } }, "\(menu.items.map(\.keyEquivalent))")

        let g = CGKeyCode(0x05), f = CGKeyCode(0x03), shifted: CGEventFlags = [.maskCommand, .maskShift]
        #expect(window.makeFirstResponder(pane))
        controller.syncFocusToSurfaceTree()
        #expect(pane.focused)
        #expect(try press(g, .maskCommand, window, menu) == "pane")
        #expect(try press(g, shifted, window, menu) == "pane")
        #expect(try press(f, shifted, window, menu) == "pane")
        #expect(await until { surface.contents(visibleOnly: true).contains("^[[103;9u^[[103;10u^[[102;10u") },
                "\(surface.contents(visibleOnly: true))")

        #expect(surface.perform(action: "start_search"))
        let search = try #require(pane.searchState)
        search.setNeedle("cat")
        #expect(await until { search.total == 3 })
        var field: NSView?
        #expect(await until {
            field = views(window.contentView).first { ($0 as? NSTextField)?.isEditable == true }
            return field != nil
        })
        #expect(window.makeFirstResponder(field) && window.firstResponder is NSText)
        #expect(try press(g, .maskCommand, window, menu) == "menu")
        #expect(await until { search.selected == 0 })
        #expect(try press(g, .maskCommand, window, menu) == "menu")
        #expect(await until { search.selected == 1 })
        #expect(try press(g, shifted, window, menu) == "menu")
        #expect(await until { search.selected == 0 })
        #expect(window.firstResponder is NSText)
        #expect(try press(f, shifted, window, menu) == "menu")
        #expect(pane.searchState == nil)
    }

    /// A file can name the same key by its place on the keyboard, and a pane takes that binding first.
    @Test(arguments: [
        ("super+key_g=new_tab", 0x05, .maskCommand, ["menuNewTab"]),
        ("super+key_g=text:hello", 0x05, .maskCommand, []),
        ("super+shift+key_g=text:hello", 0x05, [.maskCommand, .maskShift], []),
        ("super+shift+key_f=text:hello", 0x03, [.maskCommand, .maskShift], []),
        ("super+key_g=text:hel\nkeybind = chain=text:lo", 0x05, .maskCommand, []),
    ] as [(String, CGKeyCode, CGEventFlags, [String])])
    func aKeyOfAnotherActionIsNotTheKeyOfAFindItem(_ line: String, _ code: CGKeyCode, _ mods: CGEventFlags, _ expected: [String]) async throws {
        final class Target: NSObject {
            var ran: [String] = []
            @objc func run(_ item: NSMenuItem) { ran.append(item.title) }
        }
        let delegate = try #require(NSApp.delegate as? AppDelegate), menu = NSMenu(), target = Target()
        let outlets = ["menuNewTab", "menuFindNext", "menuFindPrevious", "menuHideFindBar"]
        for outlet in outlets {
            let item = menu.addItem(withTitle: outlet, action: #selector(Target.run), keyEquivalent: "")
            item.target = target
            delegate.setValue(item, forKey: outlet)
        }
        defer { outlets.forEach { delegate.setValue(nil, forKey: $0) } }
        try configure("command = /bin/sh -c 'stty raw -echo; printf READY; exec cat -v'\nkeybind = \(line)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        #expect(await until { surface.contents(visibleOnly: true).contains("READY") })
        #expect(await until { menu.items.contains { !$0.keyEquivalent.isEmpty } })
        pane.focusDidChange(true)
        #expect(try press(code, mods, window, menu) == "pane")
        #expect(target.ran == expected)
        if expected.isEmpty { #expect(await until { surface.contents(visibleOnly: true).contains("READYhello") }) }

        // The search field leaves the key to the menu.
        pane.focusDidChange(false)
        target.ran = []
        #expect(try press(code, mods, window, menu) == (expected.isEmpty ? nil : "menu"))
        #expect(target.ran == expected)
    }

    // MARK: Tabs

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

    private func tabs(_ count: Int) async throws -> [TerminalController] {
        var all = [try await open()]
        while all.count < count { all.append(try await tab(all[all.count - 1])) }
        return all
    }

    /// Config.zig window-close-tab-focus: the tab on that side, and at the edge the only neighbor.
    /// AppKit alone also looks at the tab that was selected before.
    @Test(arguments: ["right", "left"], [3, 4])
    func aClosedTabGivesTheKeysToItsNeighbor(_ side: String, _ count: Int) async throws {
        try configure("window-close-tab-focus = \(side)")
        // The edges are the same with 3 tabs.
        for closed in count == 3 ? 0..<3 : 1..<3 {
            for previous in 0..<count where previous != closed {
                let all = try await tabs(count), group = try #require(all[0].window?.tabGroup)
                defer { all.forEach(close) }
                try await select(previous, in: group)
                try await select(closed, in: group)
                #expect(try act(.closeTab(.this), in: all[closed].focusedSurface))
                #expect(await until { all[closed].window?.isVisible != true && group.windows.count == count - 1 })
                let asked = side == "left" ? closed - 1 : closed + 1
                let expected = (0..<count).contains(asked) ? asked : asked < 0 ? 1 : count - 2
                #expect(await until { group.selectedWindow === all[expected].window },
                        "closed \(closed) after \(previous), selected \(all.firstIndex { $0.window === group.selectedWindow } ?? -1)")
            }
        }
    }

    @Test(arguments: ["right", "left"]) func aClosedTabThatIsNotSelectedLeavesTheSelection(_ side: String) async throws {
        try configure("window-close-tab-focus = \(side)")
        for (selected, closed) in [(0, 1), (1, 0), (1, 2), (2, 1)] {
            let all = try await tabs(3), group = try #require(all[0].window?.tabGroup)
            defer { all.forEach(close) }
            try await select(selected, in: group)
            #expect(try act(.closeTab(.this), in: all[closed].focusedSurface))
            #expect(await until { all[closed].window?.isVisible != true && group.windows.count == 2 })
            try await Task.sleep(for: .milliseconds(100))
            #expect(group.selectedWindow === all[selected].window, "closed \(closed) beside \(selected)")
        }
    }

    /// The program of a selected tab can end while the person works in another window.
    @Test(arguments: ["right", "left"], [0, 1, 2])
    func aTabThatEndsInAWindowBehindStaysBehind(_ side: String, _ closed: Int) async throws {
        try configure("window-close-tab-focus = \(side)")
        let all = try await tabs(3), group = try #require(all[0].window?.tabGroup)
        defer { all.forEach(close) }
        try await select(closed == 0 ? 2 : 0, in: group)
        try await select(closed, in: group)
        let front = try await open()
        defer { close(front) }
        let window = try #require(front.window)
        window.makeKeyAndOrderFront(nil)
        func first() -> NSWindow? {
            NSApp.orderedWindows.first { shown in shown === window || all.contains { $0.window === shown } }
        }
        #expect(await until { first() === window })
        all[closed].closeTabImmediately()
        let expected = closed == 1 ? (side == "left" ? 0 : 2) : 1
        #expect(await until { group.windows.count == 2 && group.selectedWindow === all[expected].window })
        try await Task.sleep(for: .milliseconds(300))
        #expect(first() === window)
        #expect(all[expected].window?.isVisible == true)
    }

    /// In the window that the person works in, the neighbor also takes the keys.
    @Test(arguments: [("right", 2), ("left", 0)]) func aClosedTabOfTheKeyWindowPassesTheKeysOn(_ side: String, _ expected: Int) async throws {
        try configure("window-close-tab-focus = \(side)")
        let all = try await tabs(3), group = try #require(all[0].window?.tabGroup)
        defer { all.forEach(close) }
        try await select(1, in: group)
        nonisolated(unsafe) var asked: [NSWindow] = []
        let isKey: @convention(block) (NSWindow) -> Bool = { [weak window = all[1].window] in $0 === window }
        let ask: @convention(block) (NSWindow, AnyObject?) -> Void = { window, _ in asked.append(window) }
        let restore = [try replace(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), isKey),
                       try replace(NSWindow.self, #selector(NSWindow.makeKeyAndOrderFront(_:)), ask)]
        all[1].closeTabImmediately()
        restore.forEach { $0() }
        // AppKit asks again when the window goes.
        #expect(asked.first === all[expected].window)
    }

    @Test func aClosedTabComesBackWhereItWas() async throws {
        try configure()
        let all = try await tabs(3), group = try #require(all[0].window?.tabGroup)
        defer { all.forEach(close) }
        let pane = try #require(all[1].focusedSurface), undoManager = try #require(all[1].undoManager)
        try await select(1, in: group)
        // Steps of one event are undone together, and a person makes each step with its own.
        #expect(await until { undoManager.groupingLevel == 0 })
        #expect(try act(.closeTab(.this), in: pane))
        #expect(await until { group.selectedWindow === all[2].window && undoManager.groupingLevel == 0 })
        #expect(try act(.undo, in: all[2].focusedSurface))
        #expect(await until { group.windows.count == 3 && pane.window != nil })
        let back = try #require(group.windows[1].windowController as? TerminalController)
        keep(back)
        #expect(back.surfaceTree.contains { $0 === pane })
        #expect(await until { group.selectedWindow === back.window })
        back.window?.close()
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
        #expect(YEN.DirectSurface.board(.standard).string(forType: .string) == "pane words")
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
        let labels = { views(window.contentView?.superview).compactMap { $0 as? NSTextField } }
        #expect(await until { labels().contains { $0.stringValue == "title words" && $0.font?.familyName == family } })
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

    // MARK: Windows

    @Test func windowActionsOpenSelectAndCloseWindows() async throws {
        try configure()
        let first = try await open()
        let known = Set(TerminalController.all.map(ObjectIdentifier.init))
        #expect(try act(.newWindow, in: first.focusedSurface))
        let second = try #require(TerminalController.all.first { !known.contains(ObjectIdentifier($0)) })
        keep(second)
        #expect(await until { second.window?.isVisible == true && second.focusedSurface?.window != nil })
        #expect(second.focusedSurface?.surfaceModel is YEN.DirectSurface)

        nonisolated(unsafe) var asked: [NSWindow] = []
        let isKey: @convention(block) (NSWindow) -> Bool = { [weak window = first.window] in $0 === window }
        let ask: @convention(block) (NSWindow, AnyObject?) -> Void = { window, _ in asked.append(window) }
        let restore = [try replace(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), isKey),
                       try replace(NSWindow.self, #selector(NSWindow.makeKeyAndOrderFront(_:)), ask)]
        #if YEN_DIRECT_PANES
        // An engine pane of an earlier test would hide a call that needs the engine.
        try #require(app.app == nil)
        #endif
        for next in [true, false] { #expect(try act(.focusWindow(next: next), in: first.focusedSurface)) }
        restore.forEach { $0() }
        #expect(asked == [second.window, second.window])

        #expect(try act(.closeWindow, in: second.focusedSurface))
        #expect(await until { second.window?.isVisible != true })
        #expect(first.window?.isVisible == true)
        // One window has no other to go to.
        #expect(try !act(.focusWindow(next: true), in: first.focusedSurface))
        let third = try await open()
        #expect(try act(.closeAllWindows, in: third.focusedSurface))
        #expect(await until { [first, second, third].allSatisfy { $0.window?.isVisible != true } })
    }

    /// A command that adds a line with its pid to `file` each time it starts.
    private func counted(in file: URL) -> String { "/bin/sh -c 'echo $$ >> \(file.path); exec /bin/sleep 600'" }

    private func starts(_ file: URL) -> [String] {
        ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
    }

    private func newFile() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }

    /// Undo takes back one step at a time, as when a person makes each with its own event.
    private func step<Result>(_ manager: UndoManager, _ body: () throws -> Result) rethrows -> Result {
        manager.groupsByEvent = false
        manager.beginUndoGrouping()
        defer {
            manager.endUndoGrouping()
            manager.groupsByEvent = true
        }
        return try body()
    }

    private func insert(_ command: String, in controller: TerminalController, direct: Bool = true) throws -> YEN.SurfaceView {
        let anchor = try #require(controller.focusedSurface), factory = try #require(app.paneFactory)
        var config = YEN.SurfaceConfiguration()
        config.command = command
        let make = { controller.insertSplit(at: anchor, direction: .right) { factory.make(config) } }
        return try #require(direct ? directly(make) : make())
    }

    /// A pane that gets no layout starts by itself 1 s after it was made (`HostPane.startDeadline`).
    private func passStartDeadline(since made: ContinuousClock.Instant) async throws {
        try await Task.sleep(until: made + .milliseconds(1200), clock: .continuous)
    }

    @Test(arguments: [true, false])
    func undoCannotLaunchAClosedSplit(afterDeadline: Bool) async throws {
        try configure()
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let manager = try #require(controller.undoManager)
        try #require(await until { manager.groupingLevel == 0 })
        let pane = try step(manager) { try insert(counted(in: file), in: controller) }
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        step(manager) { controller.closeSurface(pane, withConfirmation: false) }
        try #require(!controller.surfaceTree.contains { $0 === pane })
        if afterDeadline {
            try await Task.sleep(for: .milliseconds(1500))
            #expect(starts(file).isEmpty && surface.ttyName == nil)
        }
        try #require(manager.canUndo)
        manager.undo()
        try await Task.sleep(for: .milliseconds(1500))
        #expect(starts(file).isEmpty && surface.ttyName == nil)
        #expect(controller.surfaceTree.count == 1)
    }

    @Test func undoingInsertionCancelsThePendingLaunch() async throws {
        try configure()
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let manager = try #require(controller.undoManager)
        try #require(await until { manager.groupingLevel == 0 })
        let pane = try step(manager) { try insert(counted(in: file), in: controller) }
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        manager.undo()
        try #require(controller.surfaceTree.count == 1 && manager.canRedo)
        try await Task.sleep(for: .milliseconds(1500))
        #expect(starts(file).isEmpty && surface.ttyName == nil)
        manager.redo()
        try await Task.sleep(for: .milliseconds(1500))
        #expect(controller.surfaceTree.count == 1)
        #expect(starts(file).isEmpty && surface.ttyName == nil)
    }

    @Test func movingTheLastPaneBeforeLayoutKeepsItsLaunch() async throws {
        try configure()
        let source = try await open(), destination = try await open(), file = newFile()
        defer { close(destination); close(source) }
        let anchor = try #require(destination.focusedSurface), factory = try #require(app.paneFactory)
        var config = YEN.SurfaceConfiguration()
        config.command = counted(in: file)
        let pane = directly { factory.make(config) }
        source.surfaceTree = .init(view: pane)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        destination.performSplitAction(.drop(.init(payload: pane, destination: anchor, zone: .right)))
        try #require(destination.surfaceTree.contains(pane))
        #expect(await until { pane.window === destination.window && starts(file).count == 1 })
        #expect(source.window?.isVisible != true)
        #expect(surface.ttyName != nil && !pane.processExited)
    }

    @Test func aWindowClosedBeforeLayoutCannotLaunchItsSplit() async throws {
        try configure()
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let pane = try insert(counted(in: file), in: controller)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        controller.window?.close()
        try await Task.sleep(for: .milliseconds(1500))
        #expect(starts(file).isEmpty && surface.ttyName == nil)
    }

    /// The split of one tab waits for its first layout while something closes all tabs from its neighbor, or the others.
    @Test(arguments: [HostAction.closeWindow, .closeAllWindows, .closeTab(.other)])
    func aGroupClosedBeforeLayoutCannotLaunchItsSplit(_ action: HostAction) async throws {
        try configure()
        let first = try await open(), second = try await tab(first), file = newFile()
        defer { close(first) }
        let manager = try #require(first.undoManager)
        var known = TerminalController.all
        try #require(await until { manager.groupingLevel == 0 })
        let pane = try step(manager) { try insert(counted(in: file), in: second) }, made = ContinuousClock.now
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        #expect(try step(manager) { try act(action, in: first.focusedSurface) })
        let left = action == .closeTab(.other) ? 1 : 0
        #expect(await until { [first, second].filter { $0.window?.isVisible == true }.count == left })

        // Undo, Redo and Undo again: the tabs come back, each with the one pane that ran.
        for turn in 0..<2 {
            try #require(manager.canUndo)
            manager.undo()
            let back = TerminalController.all.filter { new in !known.contains { $0 === new } && !new.surfaceTree.isEmpty }
            back.forEach(keep)
            known += back
            #expect(back.count == 2 - left && back.allSatisfy { $0.surfaceTree.count == 1 && !$0.surfaceTree.contains(pane) })
            #expect(await until { back.allSatisfy { $0.window?.tabGroup?.windows.count == 2 && $0.focusedSurface?.window != nil } })
            #expect(back.allSatisfy { $0.focusedSurface?.processExited == false })
            guard turn == 0 else {
                defer { back.forEach { $0.window?.close() } }
                try await passStartDeadline(since: made)
                #expect(starts(file).isEmpty && surface.ttyName == nil)
                break
            }
            try #require(manager.canRedo)
            manager.redo()
            #expect(await until { back.allSatisfy { $0.window?.isVisible != true } })
        }
    }

    /// The app can still turn its run loop between the notification of a quit and its end.
    @Test func aQuitBeforeLayoutCannotLaunchTheSplit() async throws {
        try configure()
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let manager = try #require(controller.undoManager), delegate = try #require(NSApp.delegate as? AppDelegate)
        try #require(await until { manager.groupingLevel == 0 })
        let pane = try step(manager) { try insert(counted(in: file), in: controller) }, made = ContinuousClock.now
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        delegate.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
        try await passStartDeadline(since: made)
        #expect(starts(file).isEmpty && surface.ttyName == nil)
        manager.undo()
        manager.redo()
        // A pane that is laid out again would start at once.
        try await Task.sleep(for: .milliseconds(200))
        #expect(starts(file).isEmpty && surface.ttyName == nil)
        #expect(controller.surfaceTree.count == 1)
    }

    /// Its neighbor stays in the first window, so that window does not close.
    @Test func aSplitMovedBeforeLayoutStartsOnce() async throws {
        try configure()
        let source = try await open(), destination = try await open(), file = newFile()
        defer { close(destination); close(source) }
        let pane = try insert(counted(in: file), in: source), made = ContinuousClock.now
        let anchor = try #require(destination.focusedSurface)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        try #require(surface.ttyName == nil && pane.window == nil)
        destination.performSplitAction(.drop(.init(payload: pane, destination: anchor, zone: .right)))
        #expect(await until { pane.window === destination.window && starts(file).count == 1 })
        try await passStartDeadline(since: made)
        #expect(starts(file).count == 1 && !pane.processExited)
        #expect(source.window?.isVisible == true && source.surfaceTree.count == 1 && destination.surfaceTree.count == 2)
    }

    /// A pane that only Undo still holds asks nothing at a quit or a restart. Its program ends with it.
    @Test(arguments: [false, true]) func quitWhileUndoHoldsAPane(_ direct: Bool) async throws {
        try configure("command = /usr/bin/true\nwait-after-command = true\nconfirm-close-surface = true")
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let manager = try #require(controller.undoManager), delegate = try #require(NSApp.delegate as? AppDelegate)
        #expect(await until { controller.focusedSurface?.processExited == true && manager.groupingLevel == 0 })
        KeptWindows.dropPanes(except: controller)
        try #require(await until { !app.needsConfirmQuit })
        weak var closed: YEN.SurfaceView?
        try await {
            let pane = try step(manager) { try insert(counted(in: file), in: controller, direct: direct) }
            #expect(await until { starts(file).count == 1 && pane.needsConfirmQuit })
            step(manager) { controller.closeSurface(pane, withConfirmation: false) }
            closed = pane
        }()
        #expect(await until { closed?.window == nil })
        let program = try #require(starts(file).first.flatMap { Int32($0) })
        #expect(app.needsConfirmQuit && closed != nil && kill(program, 0) == 0)
        var asked = false, restarted = false
        #expect(delegate.terminate { _ in asked = true } == .terminateNow)
        delegate.confirmRestart { restarted = true }
        #expect(restarted && !asked)
        manager.removeAllActions()
        #expect(await until { closed == nil && kill(program, 0) != 0 && !app.needsConfirmQuit })
    }

    /// Its view leaves the window and comes back, and new panes would now run in a session.
    @Test func aPaneKeepsItsProgramWhenItsViewMoves() async throws {
        try configure()
        let controller = try await open(), file = newFile()
        defer { close(controller) }
        let manager = try #require(controller.undoManager), other = try #require(controller.focusedSurface)
        try #require(await until { manager.groupingLevel == 0 })
        let pane = try step(manager) { try insert(counted(in: file), in: controller) }
        #expect(await until { starts(file).count == 1 && pane.window != nil })
        // The app keeps no sessions in a test host, so the name of the host goes for as long as this test moves views.
        let host = try #require(ProcessInfo.processInfo.environment["XCTestBundlePath"])
        unsetenv("XCTestBundlePath")
        UserDefaults.standard.set(true, forKey: PersistentSessions.enabledDefaultsKey)
        defer {
            UserDefaults.standard.removeObject(forKey: PersistentSessions.enabledDefaultsKey)
            setenv("XCTestBundlePath", host, 1)
        }
        try #require(PersistentSessions.isEnabled)
        #expect(try act(.toggleSplitZoom, in: other))
        #expect(await until { pane.window == nil })
        #expect(try act(.toggleSplitZoom, in: other))
        #expect(await until { pane.window != nil })
        step(manager) { controller.closeSurface(pane, withConfirmation: false) }
        #expect(await until { pane.window == nil })
        manager.undo()
        #expect(await until { pane.window != nil })
        #expect(starts(file).count == 1 && !pane.processExited)
        let program = try #require(starts(file).first.flatMap { Int32($0) })
        #expect(kill(program, 0) == 0)
    }

    @Test func aBroadcastSkipsAClosedSplitUntilUndo() async throws {
        try configure("command = /bin/cat")
        let controller = try await open()
        defer { close(controller) }
        let left = try #require(controller.focusedSurface)
        let right = try await split(controller)
        let first = try #require(left.surfaceModel as? YEN.DirectSurface)
        let second = try #require(right.surfaceModel as? YEN.DirectSurface)
        try #require(await until { first.foregroundPID != nil && second.foregroundPID != nil })
        func both(_ text: String) -> Bool {
            [first, second].allSatisfy { $0.contents(visibleOnly: false).contains(text) }
        }
        try #require(first.panePerform(.everyPane(#"text:TOGETHER\r"#)))
        try #require(await until { both("TOGETHER") })
        try #require(try act(.toggleSplitZoom, in: right))
        try #require(await until { left.window == nil })
        try #require(second.panePerform(.everyPane(#"text:ZOOMED\r"#)))
        try #require(try act(.toggleSplitZoom, in: right))
        try #require(await until { left.window != nil && both("ZOOMED") })
        try #require(try act(.closePane, in: right))
        try #require(await until { controller.surfaceTree.count == 1 && right.window == nil && controller.focusedSurface === left })
        try #require(first.panePerform(.everyPane(#"text:ALONE\r"#)))
        try #require(await until { first.contents(visibleOnly: false).contains("ALONE") })
        try #require(try act(.undo, in: left))
        try #require(await until { controller.surfaceTree.contains { $0 === right } && right.window != nil })
        try #require(first.panePerform(.everyPane(#"text:RESTORED\r"#)))
        try #require(await until { both("RESTORED") })
        #expect(!second.contents(visibleOnly: false).contains("ALONE"))
    }

    @Test(arguments: [("", true), ("undo-timeout = 50ms", false)])
    func aClosedPaneComesBackUntilItsTimeIsOver(_ setting: String, _ inTime: Bool) async throws {
        try configure(setting)
        let controller = try await open()
        defer { close(controller) }
        let old = try #require(controller.focusedSurface), new = try await split(controller)
        #expect(try act(.closePane, in: new))
        #expect(await until { controller.surfaceTree.count == 1 && controller.focusedSurface === old })
        try await Task.sleep(for: .milliseconds(500))
        // The split itself is undone when the close no longer can be.
        let undone = try act(.undo, in: old)
        #expect(undone == inTime)
        guard inTime else { return #expect(controller.surfaceTree.count == 1) }
        #expect(await until { controller.surfaceTree.contains { $0 === new } && new.window != nil })
        #expect(try act(.redo, in: old))
        #expect(await until { controller.surfaceTree.count == 1 && new.window == nil })
    }

    @Test func anUnreadableProcessHasNoTerminalCount() {
        #expect(terminalCount(of: .max) == nil)
    }

    enum Closed: String, CaseIterable { case pane, tab, window, windowOfTabs }

    /// All processes of a Mac share 511 terminals. Undo holds a closed pane until its time is over.
    @Test(arguments: Closed.allCases, ["50ms", "1h"])
    func whatIsClosedGivesItsTerminalsBack(_ closed: Closed, _ time: String) async throws {
        try configure("undo-timeout = \(time)")
        try #require(await until { openTerminals() == 0 }, "Earlier tests hold \(openTerminals()) terminals")
        weak var last: TerminalController?
        do {
            let first = try await open(kept: false)
            last = first
            #expect(await until { openTerminals() == 1 })
            switch closed {
            case .pane:
                let new = try await split(first)
                #expect(await until { openTerminals() == 2 })
                try act(.closePane, in: new)
            case .tab:
                let new = try await tab(first, kept: false)
                #expect(await until { openTerminals() == 2 })
                try act(.closeTab(.this), in: new.focusedSurface)
            case .window:
                _ = try await split(first)
                #expect(await until { openTerminals() == 2 })
                try act(.closeWindow, in: first.focusedSurface)
            case .windowOfTabs:
                _ = try await tab(first, kept: false)
                #expect(await until { openTerminals() == 2 })
                try act(.closeWindow, in: first.focusedSurface)
            }
        }
        let left = closed == .pane || closed == .tab ? 1 : 0
        if time == "1h" {
            try await Task.sleep(for: .milliseconds(500))
            #expect(openTerminals() == 2)
            (NSApp.delegate as? AppDelegate)?.undoManager.removeAllActions()
        }
        #expect(await until { openTerminals() == left }, "\(openTerminals()) terminals are open")
        if let last { close(last) }
        #expect(await until { openTerminals() == 0 })
    }

    @Test func aWindowOpensAtTheSizeOfTheScreenWhenMaximized() async throws {
        try configure("maximize = true")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), screen = try #require(window.screen ?? NSScreen.main)
        #expect(await until { window.frame == screen.visibleFrame }, "\(window.frame) of \(screen.visibleFrame)")
    }

    /// Config.zig window-position-x: both must be set, and they count from the top left of the visible area.
    @Test(arguments: [(70, 40), (110, 25)]) func aWindowOpensAtItsConfiguredPlace(_ x: Int, _ y: Int) async throws {
        let size = "window-width = 60\nwindow-height = 12\nwindow-position-x = \(x)\n"
        func corner(_ lines: String) async throws -> (x: CGFloat, y: CGFloat) {
            try configure(size + lines)
            let controller = try await open()
            defer { close(controller) }
            let window = try #require(controller.window), area = try #require(window.screen ?? NSScreen.main).visibleFrame
            // The first layout sets the size and starts the pane, and the top left corner stays.
            #expect(await until { (controller.focusedSurface?.surfaceModel as? YEN.DirectSurface)?.ttyName != nil })
            return (window.frame.minX - area.minX, area.maxY - window.frame.maxY)
        }
        #expect(try await corner("window-position-y = \(y)") == (CGFloat(x), CGFloat(y)))
        #expect(try await corner("").x != CGFloat(x))
    }

    @Test func theFrameActionsZoomAndResetTheWindow() async throws {
        try configure("window-width = 60\nwindow-height = 20")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = controller.focusedSurface
        try await Task.sleep(for: .milliseconds(300))
        let first = window.frame, screen = try #require(window.screen ?? NSScreen.main)
        #expect(try act(.toggleMaximize, in: pane))
        #expect(await until { window.frame.height > screen.visibleFrame.height - 2 }, "\(window.frame)")
        #expect(try act(.toggleMaximize, in: pane))
        #expect(await until { window.frame.size == first.size }, "\(window.frame) \(first)")
        window.setFrame(first.insetBy(dx: -50, dy: -40), display: false)
        #expect(try act(.resetWindowSize, in: pane))
        #expect(await until { window.frame.size == first.size }, "\(window.frame) \(first)")
        #expect(try act(.toggleFloating, in: pane))
        #expect(window.level == .floating)
        #expect(try act(.toggleFloating, in: pane))
        #expect(window.level == .normal)
    }

    @Test func theCommandPaletteOpensAndCloses() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let fields = { views(controller.window?.contentView).compactMap { $0 as? NSTextField }.filter(\.isEditable).count }
        let before = fields()
        #expect(try act(.toggleCommandPalette, in: controller.focusedSurface))
        #expect(await until { fields() == before + 1 })
        #expect(try act(.toggleCommandPalette, in: controller.focusedSurface))
        #expect(await until { fields() == before })
    }

    @Test(arguments: [HostAction.promptPaneTitle, .promptTabTitle]) func aPromptedTitleReachesTheWindow(_ action: HostAction) async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(try act(action, in: controller.focusedSurface))
        #expect(await until { window.attachedSheet != nil })
        let sheet = views(window.attachedSheet?.contentView)
        let field = try #require(sheet.compactMap { $0 as? NSTextField }.first { $0.isEditable })
        let button = try #require(sheet.compactMap { $0 as? NSButton }.first { $0.title == "OK" })
        field.stringValue = "typed words"
        button.performClick(nil)
        #expect(await until { window.title == "typed words" && window.attachedSheet == nil }, "\(window.title)")
    }

    // MARK: Full screen

    /// Runs `body` and counts what AppKit's own full screen is asked for. The tool never starts it.
    private func fullscreenRequests(_ body: () async throws -> Void) async throws -> Int {
        nonisolated(unsafe) var requests = 0
        let count: @convention(block) (NSWindow, AnyObject?) -> Void = { _, _ in requests += 1 }
        let restore = try replace(NSWindow.self, #selector(NSWindow.toggleFullScreen(_:)), count)
        defer { restore() }
        try await body()
        return requests
    }

    @Test(arguments: ["false", "true", "visible-menu", "padded-notch"])
    func theFullscreenActionTakesTheConfiguredKind(_ kind: String) async throws {
        try configure("macos-non-native-fullscreen = \(kind)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = controller.focusedSurface
        let before = window.frame, screen = try #require(window.screen ?? NSScreen.main)
        let requests = try await fullscreenRequests { () async throws in
            #expect(try act(.toggleFullscreen, in: pane))
            guard kind != "false" else { return }
            let notch = kind == "padded-notch" ? screen.safeAreaInsets.top : 0
            #expect(await until { window.frame == NSRect(x: screen.frame.minX, y: screen.frame.minY, width: screen.frame.width,
                                                          height: screen.frame.height - notch) }, "\(window.frame) of \(screen.frame)")
            #expect(!window.styleMask.contains(.titled))
            #expect(NSApp.presentationOptions.contains(.autoHideMenuBar) == (kind != "visible-menu"))
            #expect(try act(.toggleFullscreen, in: pane))
            #expect(await until { window.frame == before && window.styleMask.contains(.titled) }, "\(window.frame) \(before)")
        }
        #expect(requests == (kind == "false" ? 1 : 0))
    }

    @Test(arguments: [("true", 1), ("non-native", 0)]) func aWindowOpensInFullScreen(_ value: String, _ expected: Int) async throws {
        try configure("fullscreen = \(value)")
        let requests = try await fullscreenRequests { () async throws in
            let controller = try await open()
            defer { close(controller) }
            let window = try #require(controller.window), screen = try #require(window.screen ?? NSScreen.main)
            if expected == 0 { #expect(await until { window.frame == screen.frame }) }
        }
        #expect(requests == expected)
    }

    // MARK: Window frame

    @Test func aWindowWithoutDecorationHasNoTitleBarAndNoTabs() async throws {
        try configure("window-decoration = none")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(!window.styleMask.contains(.titled))
        #expect(try act(.newTab, in: controller.focusedSurface))
        // A refused tab and one that is still on its way look the same at first.
        try await Task.sleep(for: .milliseconds(500))
        #expect((window.tabGroup?.windows.count ?? 1) == 1)
    }

    /// Config.zig macos-titlebar-style and macos-window-buttons.
    @Test func theTitleBarHasItsStyleAndButtons() async throws {
        for (style, buttons) in [("native", "visible"), ("transparent", "hidden"), ("tabs", "visible"), ("hidden", "visible")] {
            try configure("macos-titlebar-style = \(style)\nmacos-window-buttons = \(buttons)\nbackground = #204060")
            let controller = try await open()
            defer { close(controller) }
            let window = try #require(controller.window)
            let shown = style != "hidden" && buttons == "visible"
            for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                #expect((window.standardWindowButton(button).map { !$0.isHidden } ?? false) == shown, "\(style) \(button.rawValue)")
            }
            #expect((window.titleVisibility == .hidden) == (style == "hidden" || style == "tabs"), "\(style)")
            let bar = try #require((window as? TerminalWindow)?.titlebarContainer)
            let color = bar.firstDescendant(withClassName: "NSTitlebarView")?.layer?.backgroundColor.flatMap(NSColor.init(cgColor:))
            switch style {
            case "native":
                #expect(bar.firstDescendant(withClassName: "NSTitlebarBackgroundView")?.isHidden == false)
                #expect(color == nil)
            case "hidden":
                #expect(window.contentView?.frame.height == window.frame.height)
            default:
                #expect(bar.firstDescendant(withClassName: "NSTitlebarBackgroundView")?.isHidden == true)
                #expect(bytes(color) == [0x20, 0x40, 0x60], "\(style)")
            }
        }
    }

    @Test(arguments: [true, false]) func shadowIconAndStepsFollowTheirSettings(_ on: Bool) async throws {
        try configure("macos-window-shadow = \(on)\nmacos-titlebar-proxy-icon = \(on ? "visible" : "hidden")\nwindow-step-resize = \(on)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        #expect(await until { window.hasShadow == on })
        #expect(await until { pane.cellSize.width > 0 })
        #expect(await until { window.contentResizeIncrements == (on ? pane.cellSize : NSSize(width: 1, height: 1)) },
                "\(window.contentResizeIncrements) \(pane.cellSize)")
        let folder = NSTemporaryDirectory()
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        surface.paneSent(.workingDirectory(folder))
        #expect(await until { pane.pwd != nil })
        try await Task.sleep(for: .milliseconds(200))
        #expect((window.representedURL != nil) == on)
    }

    @Test(arguments: ["system", "never"]) func theScrollBarFollowsItsSetting(_ value: String) async throws {
        try configure("scrollbar = \(value)")
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface)
        #expect(pane.enclosingScrollView?.hasVerticalScroller == (value == "system"))
    }

    @Test(arguments: ["always", "never"]) func theDragHandleFollowsItsSetting(_ value: String) async throws {
        try configure("drag-handle = \(value)")
        let controller = try await open()
        defer { close(controller) }
        let handles = { views(controller.window?.contentView).filter { "\(type(of: $0))" == "SurfaceDragSourceView" }.count }
        if value == "always" { #expect(await until { handles() == 1 }) }
        else {
            try await Task.sleep(for: .milliseconds(500))
            #expect(handles() == 0)
        }
    }

    @Test func theSizeShowsWhereAndAsLongAsItsSettingsSay() async throws {
        for (setting, corner, stays) in [("always\nresize-overlay-position = top-left\nresize-overlay-duration = 10s", "top-left", true),
                                         ("always\nresize-overlay-position = bottom-right\nresize-overlay-duration = 100ms", "bottom-right", false),
                                         ("never\nresize-overlay-position = top-left", "", false)] {
            try configure("resize-overlay = \(setting)")
            let controller = try await open()
            defer { close(controller) }
            let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
            // A pane that just got the keys does not show its size.
            try await Task.sleep(for: .seconds(1.2))
            func shows(_ name: String) -> Bool {
                let frame = place(pane)
                let point = name == "top-left" ? NSPoint(x: frame.minX + 8, y: frame.maxY - 14) : NSPoint(x: frame.maxX - 8, y: frame.minY + 14)
                return (try? color(controller, at: point).alphaComponent).map { $0 > 0.5 } == true
            }
            window.setFrame(window.frame.insetBy(dx: 40, dy: 40), display: true)
            var seen: Set<String> = []
            let end = ContinuousClock.now + .seconds(1.5)
            while ContinuousClock.now < end {
                for name in ["top-left", "bottom-right"] where shows(name) { seen.insert(name) }
                try await Task.sleep(for: .milliseconds(15))
            }
            #expect(seen == (corner.isEmpty ? [] : [corner]), "\(setting)")
            #expect(shows("top-left") == stays, "\(setting)")
        }
    }

    // MARK: Quick terminal

    /// Only positions away from the Dock: at its edge the quick terminal hides the person's Dock.
    @Test func theQuickTerminalOpensWhereAndHowItsSettingsSay() async throws {
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        func quick(_ lines: String) throws { try configure("quick-terminal-position = center\nquick-terminal-size = 50%,400px\n\(lines)") }
        try quick("quick-terminal-animation-duration = 0\nquick-terminal-autohide = false\nquick-terminal-space-behavior = remain")
        let controller = try await open()
        defer { close(controller) }
        let pane = controller.focusedSurface
        let screen = try #require(NSScreen.main), visible = screen.visibleFrame
        #expect(try act(.toggleQuickTerminal, in: pane))
        let quickly = delegate.quickController, window = try #require(quickly.window)
        keep(quickly)
        defer { window.orderOut(nil) }
        #expect(await until { window.isVisible && window.level == .floating })
        #expect(quickly.focusedSurface?.surfaceModel is YEN.DirectSurface)
        #expect(abs(window.frame.midX - visible.midX) <= 1 && abs(window.frame.midY - visible.midY) <= 1, "\(window.frame) in \(visible)")
        #expect(window.collectionBehavior.contains(.moveToActiveSpace) && !window.collectionBehavior.contains(.canJoinAllSpaces))
        let lostKeys = Notification(name: NSWindow.didResignKeyNotification, object: window)
        quickly.windowDidResignKey(lostKeys)
        #expect(quickly.visible)

        try quick("quick-terminal-animation-duration = 0\nquick-terminal-autohide = true\nquick-terminal-space-behavior = move")
        #expect(window.collectionBehavior.contains(.canJoinAllSpaces) && !window.collectionBehavior.contains(.moveToActiveSpace))
        quickly.windowDidResignKey(lostKeys)
        #expect(await until { !quickly.visible && !window.isVisible })

        // A person who asks macOS for less motion gets none, also not here.
        let restore = try replace(NSWorkspace.self, #selector(getter: NSWorkspace.accessibilityDisplayShouldReduceMotion),
                                  { _ in false } as @convention(block) (NSWorkspace) -> Bool)
        defer { restore() }
        try quick("quick-terminal-animation-duration = 1.5")
        let start = ContinuousClock.now
        #expect(try act(.toggleQuickTerminal, in: pane))
        #expect(await until { window.isVisible && window.level == .floating })
        #expect(ContinuousClock.now - start > .seconds(1.2))
        #expect(try act(.toggleQuickTerminal, in: pane))
        #expect(await until { !window.isVisible })
    }

    @Test func aProgramThatEndsInTheQuickTerminalGivesItsTerminalBack() async throws {
        let file = newFile()
        try configure("quick-terminal-position = center\nquick-terminal-animation-duration = 0\nabnormal-command-exit-runtime = 0\ncommand = /bin/sh -c 'until [ -e \(file.path) ]; do sleep 0.1; done'")
        try #require(await until { openTerminals() == 0 }, "Earlier tests hold \(openTerminals()) terminals")
        let quickly = try #require(NSApp.delegate as? AppDelegate).quickController
        keep(quickly)
        directly { quickly.animateIn() }
        #expect(await until { quickly.window?.isVisible == true && openTerminals() == 1 })
        try Data().write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        #expect(await until { quickly.surfaceTree.isEmpty && !quickly.visible })
        #expect(await until { openTerminals() == 0 }, "\(openTerminals()) terminals are open")
    }

    /// Config.zig quick-terminal-screen. A Mac with one display tells the 3 values apart by what each needs:
    /// `main` the main display, `mouse` the pointer on a display or else the main one, and the last one the list of displays.
    @Test(arguments: [("main", [false, true, false]), ("mouse", [true, true, false]), ("macos-menu-bar", [true, false, true])])
    func theQuickTerminalOpensOnTheDisplayOfItsSetting(_ value: String, _ expected: [Bool]) async throws {
        try configure("quick-terminal-screen = \(value)\nquick-terminal-position = center\nquick-terminal-animation-duration = 0")
        let controller = try await open()
        defer { close(controller) }
        let quickly = try #require(NSApp.delegate as? AppDelegate).quickController
        keep(quickly)
        let screens = NSScreen.screens, main = try #require(NSScreen.main), far = NSPoint(x: -99_999, y: -99_999)
        let onMain = NSPoint(x: main.frame.midX, y: main.frame.midY)
        let displayClass: AnyClass = try #require(object_getClass(NSScreen.self)), eventClass: AnyClass = try #require(object_getClass(NSEvent.self))
        // Only the choice of the display sees them; AppKit asks for its displays at the same time.
        func choosing() -> Bool { Thread.callStackSymbols.contains { $0.contains("QuickTerminalScreen") } }
        var opened: [Bool] = []
        for (hasMain, hasList, pointer) in [(false, true, onMain), (true, false, onMain), (false, true, far)] {
            let restore = try [
                replace(displayClass, #selector(getter: NSScreen.screens),
                        { _ in choosing() && !hasList ? [] : screens } as @convention(block) (AnyObject) -> [NSScreen]),
                replace(displayClass, #selector(getter: NSScreen.main),
                        { _ in choosing() && !hasMain ? nil : main } as @convention(block) (AnyObject) -> NSScreen?),
                replace(eventClass, #selector(getter: NSEvent.mouseLocation),
                        { _ in pointer } as @convention(block) (AnyObject) -> NSPoint),
            ]
            let answered = try act(.toggleQuickTerminal, in: controller.focusedSurface)
            restore.forEach { $0() }
            #expect(answered)
            opened.append(quickly.visible)
            guard quickly.visible else { continue }
            #expect(await until { quickly.window?.isVisible == true && quickly.window?.level == .floating })
            quickly.animateOut()
            #expect(await until { quickly.window?.isVisible == false })
        }
        #expect(opened == expected)
    }

    @Test func eachQuickTerminalPositionIsAtItsEdge() throws {
        let screen = try #require(NSScreen.main), area = screen.visibleFrame
        let window = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        for position in [QuickTerminalPosition.top, .bottom, .left, .right, .center] {
            position.setFinal(in: window, on: screen, terminalSize: .init())
            let frame = window.frame
            #expect(area.contains(frame))
            switch position {
            case .top: #expect(frame.maxY == area.maxY)
            case .bottom: #expect(frame.minY == area.minY)
            case .left: #expect(frame.minX == area.minX)
            case .right: #expect(frame.maxX == area.maxX)
            case .center: #expect(abs(frame.midX - area.midX) <= 1 && abs(frame.midY - area.midY) <= 1)
            }
        }
    }

    // MARK: Keys of the app

    private func press(_ character: String, _ code: UInt16, _ mods: NSEvent.ModifierFlags) throws -> NSEvent {
        try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: mods, timestamp: 0, windowNumber: 0,
                                      context: nil, characters: character, charactersIgnoringModifiers: character,
                                      isARepeat: false, keyCode: code))
    }

    /// Config.zig keybind: `global:` works from every app, any other key only in this one.
    @Test func keysThatNoPaneTakesRunTheWorkOfTheApp() async throws {
        try configure("keybind = global:ctrl+shift+f5=new_window\nkeybind = super+k=new_window\nkeybind = chain=reset")
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        #expect(delegate.configHasGlobalKeybinds)
        func opened(_ event: NSEvent, bindingsOnly: Bool = false) async -> Bool {
            let before = NSApp.windows.filter { $0.isVisible && $0 is TerminalWindow }
            guard app.handleKeyPress(event, bindingsOnly: bindingsOnly) else { return false }
            var new: NSWindow?
            let came = await until {
                new = NSApp.windows.first { $0.isVisible && $0 is TerminalWindow && !before.contains($0) }
                return new != nil
            }
            (new?.windowController as? TerminalController).map { keep($0); close($0) }
            return came
        }
        let global = try press("\u{F708}", 0x60, [.control, .shift, .function]), new = try press("n", 0x2D, .command)
        YEN.DirectSurface.choose(true)
        defer { YEN.DirectSurface.choose(nil) }
        #expect(await opened(global))
        #expect(!(await opened(new)))
        try await active {
            #if !YEN_TYPED_CONFIG
            yen_app_set_focus(app.app!, true)
            defer { yen_app_set_focus(app.app!, false) }
            #endif
            #expect(await opened(new, bindingsOnly: true))
            #expect(await opened(global))
            // A chain with work for a pane, a key of a pane and a key without a binding.
            for (character, code) in [("k", UInt16(0x28)), ("a", 0x00), ("y", 0x10)] {
                let event = try press(character, code, .command)
                #expect(!app.handleKeyPress(event, bindingsOnly: true), "\(character)")
            }
            let undo = try press("z", 0x06, .command)
            var undone = false
            delegate.undoManager.registerUndo(withTarget: delegate) { _ in undone = true }
            #expect(await until { delegate.undoManager.groupingLevel == 0 })
            #expect(app.handleKeyPress(undo, bindingsOnly: true) && undone)
        }
        try configure()
        #expect(!delegate.configHasGlobalKeybinds)
    }

    /// The delegate reads this when it hears of a new configuration, to put its tap for these keys on or off.
    @Test func aGlobalKeyCountsAsSoonAsTheAppHearsOfIt() throws {
        try configure()
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        nonisolated(unsafe) var heard: [Bool] = []
        let token = NotificationCenter.default.addObserver(forName: .yenConfigDidChange, object: nil, queue: nil) { note in
            guard note.object == nil else { return }
            MainActor.assumeIsolated { heard.append(delegate.configHasGlobalKeybinds) }
        }
        defer { NotificationCenter.default.removeObserver(token) }
        try configure("keybind = global:ctrl+shift+f5=new_window")
        #expect(!heard.isEmpty && heard.allSatisfy { $0 })
        heard = []
        try configure()
        #expect(!heard.isEmpty && !heard.contains(true))
    }

    /// A pane that runs a menu item for its key must not find an item whose key another binding can perform.
    @Test func aPaneFindsNoMenuItemByAPerformableKey() throws {
        try configure("keybind = super+j=new_window")
        let menu = NSMenu(), shortcuts = AppMenuShortcutController()
        let new = menu.addItem(withTitle: "New Window", action: #selector(NSText.selectAll(_:)), keyEquivalent: "")
        let next = menu.addItem(withTitle: "Find Next", action: #selector(NSText.selectAll(_:)), keyEquivalent: "")
        menu.autoenablesItems = false
        shortcuts.sync(config: app.config, items: ["new_window": new, "navigate_search:next": next], settingsItem: nil)
        #expect(new.keyEquivalent == "j" && next.keyEquivalent == "g")
        #expect(shortcuts.matchedYENMenuItem(for: try press("j", 0x26, .command)) === new)
        #expect(shortcuts.matchedYENMenuItem(for: try press("g", 0x05, .command)) == nil)
    }

    /// A key that the file took from an action must not run it from the menu.
    @Test(arguments: [
        ("super+j=new_window", true), ("super+J=new_window\nkeybind = super+j=unbind", false),
        ("super+j=new_window\nkeybind = performable:super+j=scroll_to_selection", false),
    ])
    func aMenuRunsOnlyTheKeyThatItsActionStillHas(_ lines: String, _ has: Bool) throws {
        final class Target: NSObject {
            var ran: [String] = []
            @objc func run(_ item: NSMenuItem) { ran.append(item.title) }
        }
        #if YEN_TYPED_CONFIG
        let runs = has
        #else
        // The engine leaves both keys in the menu.
        let runs = true
        #endif
        try configure("keybind = \(lines)")
        let target = Target(), menu = NSMenu(), item = menu.addItem(withTitle: "new_window", action: #selector(Target.run), keyEquivalent: "")
        item.target = target
        let shortcuts = AppMenuShortcutController(), event = try press("j", 0x26, .command)
        shortcuts.sync(config: app.config, items: ["new_window": item], settingsItem: nil)
        #expect((shortcuts.matchedYENMenuItem(for: event) != nil) == runs)
        _ = menu.performKeyEquivalent(with: event)
        #expect(target.ran == (runs ? ["new_window"] : []))
    }

    @Test func eachTabShowsTheKeyThatSelectsIt() async throws {
        try configure("keybind = ctrl+j=goto_tab:2\nkeybind = performable:ctrl+k=goto_tab:1")
        let all = try await tabs(3)
        defer { close(all[0]) }
        #expect(await until { all.map { ($0.window as? TerminalWindow)?.keyEquivalent } == ["⌘1", "⌃J", "⌘3"] },
                "\(all.map { ($0.window as? TerminalWindow)?.keyEquivalent ?? "" })")
    }

    /// A key that no menu can show takes no place beside the other keys of the sequence.
    @Test func theKeysOfASequenceShowAsAMenuShowsThem() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface)
        let shift = UInt16(1), control = UInt16(2), option = UInt16(4), command = UInt16(8)
        let grave = try #require(KeyboardLayout.character(for: 0x32, modifiers: []))
        let keys: [(HostTrigger, KeyboardShortcut?)] = [
            (.unicode(0x4A, mods: command), .init("j", modifiers: .command)),
            (.physical(keyCode: 0x60, mods: command), nil), (.physical(keyCode: 0x53, mods: command), nil),
            (.physical(keyCode: 0x7E, mods: shift | command), .init(.upArrow, modifiers: [.shift, .command])),
            (.physical(keyCode: .max, mods: 0), nil), (.unicode(0xD800, mods: 0), nil), (.catchAll(mods: command), nil),
            (.physical(keyCode: 0x24, mods: 0), .init(.return, modifiers: [])),
            (.physical(keyCode: 0x32, mods: control | option), .init(KeyEquivalent(grave), modifiers: [.control, .option])),
        ]
        for (trigger, _) in keys { try sent(.keySequence(trigger), to: pane) }
        #expect(await until { pane.keySequence == keys.compactMap(\.1) }, "\(pane.keySequence)")
        try sent(.keySequence(nil), to: pane)
        #expect(await until { pane.keySequence.isEmpty })
    }

    /// The flags of an event name a modifier for both sides, and only the device bits tell which side is down.
    @Test func eachSideOfAModifierIsPressedAndReleased() async throws {
        try configure(#"command = /bin/sh -c 'stty raw -echo; printf "\033[>11uREADY"; exec cat -v'"#)
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface)
        let surface = try #require(pane.surfaceModel as? YEN.DirectSurface)
        #expect(await until { surface.contents(visibleOnly: true).contains("READY") })
        func change(_ code: UInt16, _ flags: NSEvent.ModifierFlags, _ sides: Int32...) throws {
            let sides = sides.reduce(0) { $0 | UInt($1) }
            pane.flagsChanged(with: try #require(NSEvent.keyEvent(
                with: .flagsChanged, location: .zero, modifierFlags: .init(rawValue: flags.rawValue | sides), timestamp: 0,
                windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)))
        }
        // Kitty protocol: 57441 to 57444 are the left keys and 57447 to 57450 the right ones.
        let keys: [(flag: NSEvent.ModifierFlags, left: UInt16, leftBit: Int32, right: UInt16, rightBit: Int32, number: Int, mods: Int)] = [
            (.shift, 0x38, NX_DEVICELSHIFTKEYMASK, 0x3C, NX_DEVICERSHIFTKEYMASK, 57441, 2),
            (.control, 0x3B, NX_DEVICELCTLKEYMASK, 0x3E, NX_DEVICERCTLKEYMASK, 57442, 5),
            (.option, 0x3A, NX_DEVICELALTKEYMASK, 0x3D, NX_DEVICERALTKEYMASK, 57443, 3),
            (.command, 0x37, NX_DEVICELCMDKEYMASK, 0x36, NX_DEVICERCMDKEYMASK, 57444, 9),
        ]
        var expected = ""
        for key in keys {
            try change(key.right, key.flag, key.rightBit)
            try change(key.left, key.flag, key.leftBit, key.rightBit)
            try change(key.right, key.flag, key.leftBit)
            try change(key.left, [])
            expected += "^[[\(key.number + 6);\(key.mods)u^[[\(key.number);\(key.mods)u"
            expected += "^[[\(key.number + 6);\(key.mods):3u^[[\(key.number);1:3u"
        }
        try change(0x39, .capsLock)
        try change(0x39, [])
        // No modifier has this key code.
        try change(0x3F, .function)
        expected += "^[[57358;65u^[[57358;1:3u"
        // `login` writes above the mark.
        func shown() -> String {
            surface.contents(visibleOnly: false).components(separatedBy: "READY").last?.filter { !$0.isWhitespace } ?? ""
        }
        #expect(await until { shown().count >= expected.count })
        #expect(shown() == expected)
    }

    // MARK: Secure input

    /// The app is active, and the window has the keys, as when a person works in it.
    /// AppKit must not hear of the first, or it makes windows its main window. The tool answers for the system's secure input.
    private func active(_ controller: TerminalController? = nil, _ body: () async throws -> Void) async throws {
        let isActive: @convention(block) (NSApplication) -> Bool = { _ in
            Thread.callStackSymbols.prefix(4).contains { $0.contains("SecureInput") || $0.contains("handleKeyPress") }
        }
        let isKey: @convention(block) (NSWindow) -> Bool = { [weak window = controller?.window] in $0 === window }
        let restore = [try replace(NSApplication.self, #selector(getter: NSApplication.isActive), isActive),
                       try replace(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), isKey)]
        defer { restore.forEach { $0() } }
        controller?.syncFocusToSurfaceTree()
        try await body()
    }

    @Test(arguments: [true, false]) func aPasswordPromptSecuresTheKeysWhenItsSettingSaysSo(_ on: Bool) async throws {
        try configure("macos-auto-secure-input = \(on)")
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface)
        try await active(controller) {
            try sent(.secureInput(true), to: pane)
            #expect(SecureInput.shared.enabled == on)
            try sent(.secureInput(false), to: pane)
            #expect(!SecureInput.shared.enabled)
        }
    }

    @Test(arguments: [true, false]) func theSecureInputActionTurnsItOnAndOff(_ on: Bool) async throws {
        try configure("macos-auto-secure-input = \(on)")
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface), other = try await split(controller)
        try await active(controller) {
            try act(.toggleSecureInput, in: other)
            #expect(SecureInput.shared.enabled == on)
            // Only the pane with the keys keeps them secure.
            try act(.focusSplit(.previous), in: other)
            #expect(await until { !SecureInput.shared.enabled })
            try act(.focusSplit(.next), in: pane)
            #expect(await until { SecureInput.shared.enabled == on })
            try act(.toggleSecureInput, in: other)
            #expect(!SecureInput.shared.enabled)
        }
    }

    @Test(arguments: [true, false]) func aShieldShowsSecureInputWhenItsSettingSaysSo(_ on: Bool) async throws {
        try configure("macos-secure-input-indication = \(on)")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
        // The middle of the 25 point picture, which has 5 points of its own around it and 10 to the edges.
        func shield() -> Bool {
            let frame = place(pane)
            return (20...35).contains { inset in
                (try? color(controller, at: NSPoint(x: frame.maxX - CGFloat(inset), y: frame.maxY - CGFloat(inset))).alphaComponent)
                    .map { $0 > 0.5 } == true
            }
        }
        #expect(!shield())
        try await active(controller) {
            try act(.toggleSecureInput, in: pane)
            if on { #expect(await until { shield() }) }
            else {
                try await Task.sleep(for: .milliseconds(400))
                #expect(SecureInput.shared.enabled && !shield())
            }
            try act(.toggleSecureInput, in: pane)
            #expect(await until { !shield() })
        }
    }

    // MARK: Bell, notifications and progress

    @Test(arguments: [true, false]) func theBellShowsInTheTitleAndAtTheBorder(_ on: Bool) async throws {
        try configure("bell-features = \(on ? "title,border" : "no-title,no-border"),no-attention\ntitle = words")
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = try #require(controller.focusedSurface)
        #expect(await until { window.title == "words" })
        try sent(.bell, to: pane)
        let edge = NSPoint(x: place(pane).minX + 1.5, y: place(pane).midY)
        #expect(await until { pane.bell })
        if on { #expect(await until { window.title == "🔔 words" && (try? color(controller, at: edge).alphaComponent).map { $0 > 0.4 } == true }) }
        else {
            try await Task.sleep(for: .milliseconds(600))
            #expect(try window.title == "words" && color(controller, at: edge).alphaComponent < 0.05)
        }
    }

    /// The system's beep is only for a person: it can not be recorded, and it would sound.
    @Test(arguments: [true, false]) func theBellPlaysItsSoundAtItsVolume(_ on: Bool) async throws {
        let path = "/System/Library/Sounds/Ping.aiff"
        try configure("bell-features = \(on ? "audio" : "no-audio"),no-system,no-attention\nbell-audio-path = \(path)\nbell-audio-volume = 0.25")
        let expected = try #require(NSSound(contentsOfFile: path, byReference: true)).duration
        nonisolated(unsafe) var played: [(Float, TimeInterval)] = []
        let play: @convention(block) (NSSound) -> Bool = { played.append(($0.volume, $0.duration)); return true }
        let restore = try replace(NSSound.self, #selector(NSSound.play), play)
        defer { restore() }
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        _ = delegate.perform(Selector(("yenBellDidRing:")), with: Notification(name: .yenBellDidRing) as NSNotification)
        if on { #expect(await until { played.count == 1 }) }
        else { try await Task.sleep(for: .milliseconds(500)) }
        #expect(played.map(\.0) == (on ? [0.25] : []))
        #expect(played.allSatisfy { $0.1 == expected })
    }

    /// The pane's list holds what it gave to Notification Center, which a test host never reaches.
    @Test func aFinishedCommandNotifiesAsItsSettingsSay() async throws {
        for (when, focused, seconds, action, notes, bells) in [
            ("never", false, 9, "bell,notify", 0, 0), ("always", true, 9, "bell,notify", 1, 1), ("always", true, 6, "bell,notify", 0, 0),
            ("unfocused", true, 9, "bell,notify", 0, 0), ("unfocused", false, 9, "no-bell,notify", 1, 0), ("unfocused", false, 9, "bell,no-notify", 0, 1),
        ] {
            try configure("notify-on-command-finish = \(when)\nnotify-on-command-finish-after = 8s\nnotify-on-command-finish-action = \(action)")
            let controller = try await open()
            defer { close(controller) }
            let pane = try #require(controller.focusedSurface)
            pane.focusDidChange(focused)
            #expect(pane.focused == focused)
            nonisolated(unsafe) var rung = 0
            let token = NotificationCenter.default.addObserver(forName: .yenBellDidRing, object: pane, queue: nil) { _ in rung += 1 }
            defer { NotificationCenter.default.removeObserver(token) }
            try sent(.commandFinished(exitCode: 0, nanoseconds: UInt64(seconds) * 1_000_000_000), to: pane)
            #expect(pane.notificationIdentifiers.count == notes && rung == bells, "\(when) \(focused) \(seconds) \(action)")
        }
    }

    @Test(arguments: [true, false]) func progressIsABarAtTheTop(_ on: Bool) async throws {
        try configure("progress-style = \(on)")
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface)
        try sent(.progress(state: 1, percent: 90), to: pane)
        func bar() -> Bool {
            stride(from: 0.5, through: 3, by: 0.5).contains {
                (try? color(controller, at: NSPoint(x: place(pane).midX, y: place(pane).maxY - $0)).alphaComponent).map { $0 > 0.5 } == true
            }
        }
        if on {
            #expect(await until { bar() })
            try sent(.progress(state: 0, percent: 0), to: pane)
            #expect(await until { !bar() })
        } else {
            try await Task.sleep(for: .milliseconds(400))
            #expect(!bar())
        }
    }

    // MARK: The app

    /// AppKit still lists the closed windows of the tests before.
    private func forgetWindows() {
        for controller in TerminalController.all {
            keep(controller)
            controller.window = nil
        }
    }

    @Test func theAppStartsAndEndsAsItsSettingsSay() async throws {
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        for stays in [true, false] {
            try configure("quit-after-last-window-closed = \(!stays)\ninitial-window = \(stays)")
            #expect(delegate.applicationShouldTerminateAfterLastWindowClosed(NSApp) == !stays)
            forgetWindows()
            try #require(TerminalController.all.isEmpty)
            // A test host opens no first window of its own.
            let mark = "XCTestBundlePath", value = try #require(ProcessInfo.processInfo.environment[mark])
            unsetenv(mark)
            directly { delegate.launchInitialTerminalWindowIfNeeded() }
            setenv(mark, value, 1)
            #expect(TerminalController.all.count == (stays ? 1 : 0))
            for controller in TerminalController.all {
                keep(controller)
                #expect(await until { controller.window?.isVisible == true })
                close(controller)
            }
        }
    }

    @Test(arguments: ["never", "default", "always"]) func windowsAreSavedAsTheirSettingSays(_ value: String) async throws {
        try configure("window-save-state = \(value)")
        // The setting that macOS itself reads.
        let domain = try #require(Bundle.main.bundleIdentifier)
        try #require(domain.hasPrefix("com.yenchat.vt-app-tests."))
        let stored = UserDefaults.standard.persistentDomain(forName: domain)?["NSQuitAlwaysKeepsWindows"] as? Bool
        #expect(stored == ["never": false, "always": true][value])
        let controller = try await open()
        defer { close(controller) }
        #expect(controller.window?.isRestorable == (value != "never"))
    }

    @Test(arguments: [("new-tab", 0), ("new-window", 1)]) func aFolderDroppedOnTheDockOpensAsItsSettingSays(_ value: String, _ windows: Int) async throws {
        try configure("macos-dock-drop-behavior = \(value)")
        let delegate = try #require(NSApp.delegate as? AppDelegate)
        forgetWindows()
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window)
        #expect(directly { delegate.application(NSApp, openFile: "/private/tmp") })
        let new = try #require(TerminalController.all.first { $0 !== controller })
        keep(new)
        #expect(await until { new.window?.isVisible == true })
        #expect((window.tabGroup?.windows.count ?? 1) == 2 - windows)
        if windows == 1 { new.window?.close() }
    }

    @Test func scriptsRunOnlyWhenAllowed() throws {
        for allowed in [true, false] {
            try configure("macos-applescript = \(allowed)")
            let command = NSScriptCommand()
            #expect(NSApp.validateScript(command: command) == allowed)
            #expect(command.scriptErrorNumber == (allowed ? 0 : errAEEventNotPermitted))
        }
    }

    @Test func theDockIconFollowsItsSetting() throws {
        nonisolated(unsafe) var asked: [Int] = []
        let set: @convention(block) (NSApplication, Int) -> Bool = { asked.append($1); return true }
        let restore = try replace(NSApplication.self, #selector(NSApplication.setActivationPolicy(_:)), set)
        defer { restore() }
        for value in ["always", "never"] { try configure("macos-hidden = \(value)") }
        #expect(asked == [NSApplication.ActivationPolicy.accessory.rawValue, NSApplication.ActivationPolicy.regular.rawValue])
    }

    @Test func updateChecksFollowTheirSetting() async throws {
        let model = try #require(NSApp.delegate as? AppDelegate).updateController.settingsModel
        for (value, checks) in [("off", false), ("check", true), ("off", false), ("download", true)] {
            try configure("auto-update = \(value)")
            #expect(await until { model.automaticChecks == checks && model.automaticChecksLocked })
        }
        try configure()
        #expect(await until { !model.automaticChecksLocked })
    }

    @Test func theUpdateActionAsksForTheNewestVersion() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        nonisolated(unsafe) var checks = 0
        let check: @convention(block) (SPUUpdater) -> Void = { _ in checks += 1 }
        let restore = [try replace(SPUUpdater.self, #selector(SPUUpdater.checkForUpdates), check),
                       try replace(SPUUpdater.self, #selector(getter: SPUUpdater.sessionInProgress),
                                   { _ in false } as @convention(block) (SPUUpdater) -> Bool)]
        defer { restore.forEach { $0() } }
        #expect(try act(.checkForUpdates, in: controller.focusedSurface))
        #expect(checks == 1)
    }

    @Test func theConfigurationFileOpensAndLoadsAgain() async throws {
        try configure("background = #112233")
        let controller = try await open()
        defer { close(controller) }
        let pane = try #require(controller.focusedSurface), path = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        nonisolated(unsafe) var opened: [URL] = []
        let open: @convention(block) (NSWorkspace, NSArray, NSURL, AnyObject, AnyObject?) -> Void = { _, urls, _, _, _ in
            opened += urls as? [URL] ?? []
        }
        let restore = try replace(NSWorkspace.self, Selector(("openURLs:withApplicationAtURL:configuration:completionHandler:")), open)
        #expect(try act(.openConfig, in: pane))
        restore()
        #expect(opened.map(\.path) == [path])

        try Data("background = #445566\n".utf8).write(to: URL(fileURLWithPath: path))
        #expect(try act(.reloadConfig, in: pane))
        #expect(await until { bytes(NSColor(pane.derivedConfig.backgroundColor)) == [0x44, 0x55, 0x66] })
    }

    @Test func hidingAndQuittingAskMacOS() async throws {
        try configure()
        let controller = try await open()
        defer { close(controller) }
        let window = try #require(controller.window), pane = controller.focusedSurface
        nonisolated(unsafe) var asked: [String] = [], active = true
        let note = { (name: String) -> @convention(block) (NSApplication, AnyObject?) -> Void in { _, _ in asked.append(name) } }
        let show: @convention(block) (NSApplication) -> Void = { _ in asked.append("show") }
        let isActive: @convention(block) (NSApplication) -> Bool = { _ in active }
        let key: @convention(block) (NSApplication) -> NSWindow? = { _ in window }
        let restore = [try replace(NSApplication.self, #selector(getter: NSApplication.isActive), isActive),
                       try replace(NSApplication.self, #selector(getter: NSApplication.keyWindow), key),
                       try replace(NSApplication.self, #selector(NSApplication.hide(_:)), note("hide")),
                       try replace(NSApplication.self, #selector(NSApplication.terminate(_:)), note("quit")),
                       try replace(NSApplication.self, Selector(("activate")), show)]
        #expect(try act(.toggleVisibility, in: pane))
        active = false
        #expect(try act(.toggleVisibility, in: pane))
        #expect(try act(.quit, in: pane))
        restore.forEach { $0() }
        #expect(asked == ["hide", "show", "quit"])
    }
}
#endif
