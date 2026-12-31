import AppKit
import Combine
import Foundation
import SwiftUI
import Testing
import YENKit
@testable import YEN

/// The Tab Sidebar once re-derived its background from the Settings theme
/// catalog by exact name. Any state the engine resolves differently then drew
/// a rail that did not match the terminal: no `theme` line, a name that differs
/// only in case, an explicit `background`, or a theme given by path.
@MainActor
@Suite(.serialized)
struct TerminalChromeAppearanceTests {
    @Test func releasingAConfigFreesItsNativeAllocation() async throws {
        let raw = try #require(yen_config_new())
        let zone = try #require(malloc_zone_from_ptr(raw))
        let control = try #require(malloc_zone_malloc(zone, malloc_size(raw)))
        defer { malloc_zone_free(zone, control) }
        var probe = AllocationProbe(address: UInt(bitPattern: raw), control: UInt(bitPattern: control))
        var owner: YEN.Config? = YEN.Config(config: raw)
        weak let witness = owner
        let wasLive = try withExtendedLifetime(owner) { try probe.isLive(in: zone) }
        try #require(wasLive)
        owner = nil
        try #require(witness == nil)

        // An unrelated allocation can briefly reuse the address. A leak occupies it continuously.
        var stillLive = try probe.isLive(in: zone)
        for _ in 0..<20 where stillLive {
            try await Task.sleep(for: .milliseconds(5))
            stillLive = try probe.isLive(in: zone)
        }
        #expect(!stillLive)
    }

    @Test func refocusingATabUsesTheCurrentGroupWidth() throws {
        let windows = (0..<3).map { _ in
            NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 600),
                     styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        }
        windows.forEach { $0.isReleasedWhenClosed = false }
        defer { windows.forEach { $0.close() } }

        let firstContent = try #require(windows[0].contentView)
        let secondContent = try #require(windows[2].contentView)
        let firstHost = NSView()
        let secondHost = NSView()
        firstHost.translatesAutoresizingMaskIntoConstraints = false
        secondHost.translatesAutoresizingMaskIntoConstraints = false
        firstContent.addSubview(firstHost)
        secondContent.addSubview(secondHost)
        let firstStrip = WorkspaceTabStrip()
        let secondStrip = WorkspaceTabStrip()

        windows[0].addTabbedWindow(windows[1], ordered: .above)
        let group = try #require(windows[1].tabGroup)
        firstStrip.fit(firstHost, to: group)
        firstContent.layoutSubtreeIfNeeded()
        let twoTabWidth = firstHost.frame.width
        #expect(twoTabWidth > 0)

        windows[0].addTabbedWindow(windows[2], ordered: .above)
        secondStrip.fit(secondHost, to: group)
        secondContent.layoutSubtreeIfNeeded()
        #expect(secondHost.frame.width > twoTabWidth)

        group.removeWindow(windows[1])
        group.selectedWindow = windows[2]
        // The test host can stay in the background while another app owns focus.
        NotificationCenter.default.post(name: NSWindow.didBecomeMainNotification, object: windows[2])
        secondContent.layoutSubtreeIfNeeded()
        #expect(group.selectedWindow === windows[2])
        #expect(group.windows.count == 2)
        #expect(secondHost.frame.width == twoTabWidth)
    }

    @Test func tabStripDoesNotSetTheMinimumWindowWidth() {
        let titlebar = NSView()
        let host = NSView()
        titlebar.addSubview(host)
        host.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            host.leadingAnchor.constraint(equalTo: titlebar.leadingAnchor, constant: 70),
            host.trailingAnchor.constraint(lessThanOrEqualTo: titlebar.trailingAnchor),
        ])

        let tabs = WorkspaceTabStrip()
        tabs.fit(host, to: nil)
        #expect(titlebar.fittingSize.width == 70)
    }

    @Test func tabStripClearsTheFullscreenButtonsWhenTheSystemControlsAppear() {
        let titlebar = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 40))
        let tabs = NSView()
        let buttons = NSView()
        for view in [tabs, buttons] {
            titlebar.addSubview(view)
            view.translatesAutoresizingMaskIntoConstraints = false
        }
        let buttonsStart = buttons.leftAnchor.constraint(equalTo: titlebar.leftAnchor)
        NSLayoutConstraint.activate([
            WorkspaceTabStrip.start(tabs, at: titlebar.leftAnchor, inset: 70),
            WorkspaceTabStrip.end(tabs, at: titlebar.rightAnchor),
            buttons.widthAnchor.constraint(equalToConstant: 62),
            buttonsStart,
        ])
        let strip = WorkspaceTabStrip()
        strip.fit(tabs, to: nil)
        strip.place(after: buttons)
        for inset: CGFloat in [0, 81, 0] {
            buttonsStart.constant = inset
            titlebar.layoutSubtreeIfNeeded()
            #expect(tabs.frame.minX >= buttons.frame.maxX)
            #expect(tabs.frame.maxX == titlebar.bounds.maxX)
        }
    }

    @Test func tabStripClearsTheUpdateStatusAndTheFullscreenButtonsTogether() {
        let titlebar = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 40))
        let tabs = NSView()
        let buttons = NSView()
        let update = NSView()
        for view in [tabs, buttons, update] {
            titlebar.addSubview(view)
            view.translatesAutoresizingMaskIntoConstraints = false
        }
        NSLayoutConstraint.activate([
            WorkspaceTabStrip.start(tabs, at: titlebar.leftAnchor, inset: 70),
            WorkspaceTabStrip.end(tabs, at: titlebar.rightAnchor),
            buttons.leftAnchor.constraint(equalTo: titlebar.leftAnchor, constant: 80),
            buttons.widthAnchor.constraint(equalToConstant: 62),
            update.leftAnchor.constraint(equalTo: buttons.rightAnchor, constant: 8),
            update.widthAnchor.constraint(equalToConstant: 500),
        ])
        let strip = WorkspaceTabStrip()
        strip.place(after: update, as: .update)
        strip.place(after: buttons)
        // Fitting after the neighbors are known must keep both clearances.
        strip.fit(tabs, to: nil)
        titlebar.layoutSubtreeIfNeeded()
        #expect(tabs.frame.minX >= update.frame.maxX)
        #expect(tabs.frame.maxX == titlebar.bounds.maxX)

        // Hiding the update status releases only its clearance.
        strip.place(after: nil, as: .update)
        titlebar.layoutSubtreeIfNeeded()
        #expect(tabs.frame.minX >= buttons.frame.maxX)
        #expect(tabs.frame.minX < update.frame.maxX)
    }

    /// A window without titlebar tabs has no place for the capsule, and nothing
    /// is drawn over its terminal content: the menu badge is its only signal.
    @Test func windowsWithoutTitlebarTabsHaveNoUpdateCapsule() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300),
                              styleMask: [.titled], backing: .buffered, defer: true)
        window.toolbar = NSToolbar(identifier: "plain")
        #expect(UpdateTitlebarStatus(window: window, controller: UpdateController()) == nil)
        #expect(UpdateTitlebarStatus(window: nil, controller: UpdateController()) == nil)
    }

    @Test func theRailHasTheEnginesBackgroundAndFollowsOnlyTheAppsConfig() throws {
        let center = NotificationCenter()
        let first = try TemporaryConfig("background = #112233\n")
        let appearance = TerminalChromeAppearance(config: first, notificationCenter: center)
        #expect(rgb(appearance.backgroundColor) == RGB(red: 0x11, green: 0x22, blue: 0x33))

        var redraws = 0
        let subscription = appearance.objectWillChange.sink { redraws += 1 }
        defer { subscription.cancel() }
        func change(_ config: YEN.Config, of surface: NSObject? = nil) {
            center.post(
                name: .yenConfigDidChange, object: surface, userInfo: [Notification.Name.YENConfigChangeKey: config]
            )
        }

        let second = try TemporaryConfig("background = #445566\n")
        change(second)
        #expect(rgb(appearance.backgroundColor) == RGB(red: 0x44, green: 0x55, blue: 0x66))
        change(second)
        #expect(redraws == 1, "The same color redraws nothing")

        // The whole window shares the rail, so the config of one pane must not color it.
        change(try TemporaryConfig("background = #ff0000\n"), of: NSObject())
        #expect(rgb(appearance.backgroundColor) == RGB(red: 0x44, green: 0x55, blue: 0x66))
    }

    @Test func fallsBackToTheSystemWindowColorWithoutAConfig() {
        let appearance = TerminalChromeAppearance(config: nil, notificationCenter: NotificationCenter())
        #expect(appearance.backgroundColor == Color(NSColor.windowBackgroundColor))
    }

    /// The rail draws the theme's background, and its panel or window can have the
    /// other appearance: `window-theme = system`, or OSC 11 in a docked window.
    /// Its text must read on the color the rail draws.
    @Test(arguments: [("#fdf6e3", NSAppearance.Name.darkAqua), ("#1e2029", .aqua)])
    func sidebarTextReadsOnTheThemeInTheOtherAppearance(background: String, appearance: NSAppearance.Name) throws {
        let chrome = TerminalChromeAppearance(
            config: try TemporaryConfig("background = \(background)\n"),
            notificationCenter: NotificationCenter()
        )
        for style in [TabSidebarStyle.floating, .docked] {
            let rail = TabSidebarView(model: TabSidebarDataSource(), style: style, chrome: chrome)
                .frame(height: 140)
            let levels = try lightness(of: rail, appearance: appearance)
            let range = try #require(levels.max()) - #require(levels.min())
            #expect(range > 0.5, "\(style) rail on \(background): text differs from the background by \(range)")
        }
    }

    /// The badge sits on a pane header that draws the pane's own background, so it
    /// must not paint a system window color there.
    @Test(arguments: [NSAppearance.Name.aqua, .darkAqua])
    func activityBadgeShowsTheHeaderBehindIt(appearance: NSAppearance.Name) throws {
        let image = try bitmap(
            of: PaneActivityIcon(activity: .terminal).background(Color(red: 0, green: 1, blue: 0)),
            appearance: appearance
        )
        let pixels = colors(in: image)
        let header = pixels.filter { $0.greenComponent > 0.9 && $0.redComponent < 0.1 && $0.blueComponent < 0.1 }
        #expect(Double(header.count) / Double(pixels.count) > 0.5, "\(header.count) of \(pixels.count) pixels")
    }

    private func bitmap(of view: some View, appearance: NSAppearance.Name) throws -> NSBitmapImageRep {
        let host = NSHostingView(rootView: view)
        host.appearance = NSAppearance(named: appearance)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        host.layoutSubtreeIfNeeded()
        let image = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: image)
        return image
    }

    private func colors(in image: NSBitmapImageRep) -> [NSColor] {
        (0..<image.pixelsHigh).flatMap { y in
            (0..<image.pixelsWide).compactMap { x in
                image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)
            }
        }
    }

    private func lightness(of view: some View, appearance: NSAppearance.Name) throws -> [Double] {
        colors(in: try bitmap(of: view, appearance: appearance)).filter { $0.alphaComponent > 0.99 }.map(\.luminance)
    }

    private struct RGB: Equatable {
        let red: Int
        let green: Int
        let blue: Int
    }

    private func rgb(_ color: Color) -> RGB? {
        guard let converted = NSColor(color).usingColorSpace(.sRGB) else { return nil }
        return RGB(
            red: Int((converted.redComponent * 255).rounded()),
            green: Int((converted.greenComponent * 255).rounded()),
            blue: Int((converted.blueComponent * 255).rounded())
        )
    }
}

// Observe the allocation without dereferencing a pointer after its owner goes away.
private struct AllocationProbe {
    let address, control: UInt
    var found = false
    var foundControl = false

    mutating func isLive(in zone: UnsafeMutablePointer<malloc_zone_t>) throws -> Bool {
        // A zone scan can fail while other threads allocate. Only a complete scan can establish absence.
        var status = scan(in: zone)
        for _ in 0..<3 where status == KERN_FAILURE { status = scan(in: zone) }
        try #require(status == KERN_SUCCESS)
        try #require(foundControl)
        return found
    }

    private mutating func scan(in zone: UnsafeMutablePointer<malloc_zone_t>) -> kern_return_t {
        found = false
        foundControl = false
        return zone.pointee.introspect.pointee.enumerator(
            mach_task_self_, &self, UInt32(MALLOC_PTR_IN_USE_RANGE_TYPE), UInt(bitPattern: zone), nil
        ) { _, context, _, ranges, count in
            guard let context, let ranges else { return }
            let probe = context.assumingMemoryBound(to: AllocationProbe.self)
            for range in UnsafeBufferPointer(start: ranges, count: Int(count)) {
                if range.address == probe.pointee.address { probe.pointee.found = true }
                if range.address == probe.pointee.control { probe.pointee.foundControl = true }
            }
        }
    }
}
