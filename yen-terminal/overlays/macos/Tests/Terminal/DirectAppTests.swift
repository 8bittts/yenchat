#if YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

// A closed window that is gone can end the tool, as in the app's own test host.
@MainActor private var retained: [NSWindowController] = []

/// All processes of a Mac share 511 terminals, and `retained` holds the closed windows with their panes.
@MainActor func dropKeptPanes(except controller: NSWindowController? = nil) {
    for case let old as BaseTerminalController in retained where old !== controller && !old.surfaceTree.isEmpty {
        old.surfaceTree = .init()
        // This window outlives its panes, and SwiftUI holds the last one until the window shows another.
        if old is QuickTerminalController {
            old.window?.contentView = TerminalViewContainer { TerminalView(yen: old.yen, viewModel: old, delegate: old) }
        }
    }
}

/// The delegate takes these only when the app launches.
@MainActor private let requests: Void = {
    for (name, selector) in [(YEN.Notification.yenNewTab, "yenNewTab:"), (YEN.Notification.yenNewWindow, "yenNewWindow:"),
                             (.yenConfigDidChange, "yenConfigDidChange:")] {
        NotificationCenter.default.addObserver(NSApp.delegate as Any, selector: Selector(selector), name: name, object: nil)
    }
}()

/// What a view and the views in it say. SwiftUI's elements answer the accessibility selectors without the protocol.
@MainActor func spoken(in element: Any) -> [String] {
    (element as? NSView)?.layoutSubtreeIfNeeded()
    func ask(_ selector: Selector) -> Any? {
        guard let element = element as? NSObject, element.responds(to: selector) else { return nil }
        return element.perform(selector)?.takeUnretainedValue()
    }
    let own = ask(#selector(NSAccessibilityProtocol.accessibilityValue)) as? String
    let children = ask(#selector(NSAccessibilityProtocol.accessibilityChildren)) as? [Any] ?? []
    return [own].compactMap(\.self) + children.flatMap(spoken)
}

/// SwiftUI builds its accessibility elements only for a client.
@MainActor func asAccessibilityClient(_ body: () async throws -> Void) async rethrows {
    let client = NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface")
    NSApp.accessibilitySetValue(true, forAttribute: client)
    defer { NSApp.accessibilitySetValue(false, forAttribute: client) }
    try await body()
}

/// The masters of the pseudo terminals that this process holds.
func openTerminals() -> Int {
    // The process may open 245760 files, so asking for each number takes a third of a second.
    let stride = MemoryLayout<proc_fdinfo>.stride
    let count = Int(proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, nil, 0)) / stride
    var open = [proc_fdinfo](repeating: .init(), count: count + 64)
    let bytes = proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, &open, Int32(open.count * stride))
    return open.prefix(Int(bytes) / stride).count { file in
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        return fcntl(file.proc_fd, F_GETPATH, &path) == 0 && String(cString: path) == "/dev/ptmx"
    }
}

/// What a suite needs to drive the app's own windows with panes on YEN's own engine.
@MainActor
protocol DirectAppTests {
    var app: YEN.App { get }
}

extension YEN.DirectSurface {
    /// Which engine the next panes of this process run on; nil is the choice of the build.
    /// The choice stays in this process: on a loaded Mac, a pane did not always follow a preference that was set just before.
    static func choose(_ direct: Bool?) {
        var arguments = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
        arguments[settingKey] = direct
        UserDefaults.standard.setVolatileDomain(arguments, forName: UserDefaults.argumentDomain)
    }
}

extension DirectAppTests {
    static func testedApp() throws -> YEN.App {
        requests
        dropKeptPanes()
        return try #require((NSApp.delegate as? AppDelegate)?.yen)
    }

    func keep(_ controller: NSWindowController) { retained.append(controller) }

    /// The panes that `body` makes run on YEN's own engine.
    func directly<Result>(_ body: () throws -> Result) rethrows -> Result {
        YEN.DirectSurface.choose(true)
        defer { YEN.DirectSurface.choose(nil) }
        return try body()
    }

    /// The app reads its configuration file again with these lines in it, as a reload does.
    func configure(_ lines: String = "") throws {
        let path = try #require(ProcessInfo.processInfo.environment["YEN_CONFIG_PATH"])
        try Data("command = /bin/sleep 600\nconfirm-close-surface = false\n\(lines)\n".utf8).write(to: URL(fileURLWithPath: path))
        app.reloadConfig()
        // Every window shares this one, so it holds what the tests before did.
        (NSApp.delegate as? AppDelegate)?.undoManager.removeAllActions()
    }

    func bytes(_ color: NSColor?) -> [Int]? {
        color?.usingColorSpace(.sRGB).map { [$0.redComponent, $0.greenComponent, $0.blueComponent].map { Int(($0 * 255).rounded()) } }
    }

    func until(_ condition: () -> Bool) async -> Bool {
        let end = ContinuousClock.now + .seconds(20)
        while !condition() {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }

    func open(kept: Bool = true) async throws -> TerminalController {
        let controller = directly { TerminalController.newWindow(app) }
        if kept { keep(controller) }
        let window = try #require(controller.window)
        try #require(await until { window.isVisible && controller.focusedSurface?.window != nil })
        return controller
    }

    @discardableResult
    func act(_ action: HostAction, in view: YEN.SurfaceView?) throws -> Bool {
        let pane = try #require(view?.surfaceModel as? YEN.DirectSurface)
        return directly { pane.panePerform(action) }
    }

    /// Where the pane is in its window, from the bottom left.
    func place(_ view: YEN.SurfaceView) -> NSRect { view.convert(view.bounds, to: nil) }

    func split(_ controller: TerminalController, _ direction: HostDirection = .right) async throws -> YEN.SurfaceView {
        let before = controller.surfaceTree.map(\.id)
        try act(.newSplit(direction), in: controller.focusedSurface)
        let pane = try #require(controller.surfaceTree.first { !before.contains($0.id) })
        try #require(await until { controller.focusedSurface === pane && pane.window?.firstResponder === pane })
        return pane
    }

    func close(_ controller: TerminalController) {
        let tabs = (controller.window?.tabGroup?.windows ?? []).compactMap { $0.windowController as? TerminalController }
        // The app covers such a pane with its error, which a test can take for what it looks for.
        #expect(([controller] + tabs).allSatisfy { $0.surfaceTree.allSatisfy { $0.error == nil } }, "A pane did not start")
        tabs.forEach { $0.window?.close() }
        controller.window?.close()
        #expect(NSApp.windows.allSatisfy { $0.alphaValue == 0 && !$0.isKeyWindow } && !NSApp.isActive)
    }

    /// Replaces an AppKit method that the tool must not run or can not answer. The result puts it back.
    func replace(_ type: AnyClass, _ selector: Selector, _ block: Any) throws -> () -> Void {
        let method = try #require(class_getInstanceMethod(type, selector))
        let before = method_setImplementation(method, imp_implementationWithBlock(block))
        return { method_setImplementation(method, before) }
    }

    func views(_ view: NSView?) -> [NSView] { view.map { [$0] + $0.subviews.flatMap(views) } ?? [] }

    /// The window's own drawing without the panes' text, which Metal draws.
    func color(_ controller: TerminalController, at point: NSPoint) throws -> NSColor {
        let view = try #require(controller.window?.contentView)
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        let scale = CGFloat(image.pixelsWide) / view.bounds.width
        let color = image.colorAt(x: Int(point.x * scale), y: Int((view.bounds.height - point.y) * scale))
        return try #require(color?.usingColorSpace(.sRGB))
    }

    func tab(_ controller: TerminalController, kept: Bool = true) async throws -> TerminalController {
        let window = try #require(controller.window), before = window.tabGroup?.windows ?? [window]
        try act(.newTab, in: controller.focusedSurface)
        try #require(await until { (window.tabGroup?.windows.count ?? 1) == before.count + 1 })
        let new = try #require(window.tabGroup?.windows.first { !before.contains($0) }?.windowController as? TerminalController)
        if kept { keep(new) }
        try #require(await until { new.focusedSurface?.window === new.window })
        return new
    }

    func sent(_ event: HostEvent, to pane: YEN.SurfaceView) throws {
        try #require(pane.surfaceModel as? YEN.DirectSurface).paneSent(event)
    }
}

/// Asks the engine again what `EngineAnswers.json` holds, which `scripts/rebuild/145-engine-answers.ts` writes.
enum EngineRecord {
    private struct Case: Codable { let settings: [String], answer: [String] }
    private struct Line: Encodable { let question: String, settings: [String], answer: [String] }
    private struct Record: Decodable { let answers: [String: Case] }

    /// Adds the answer to the file `answers.jsonl` in the tool's home, and compares it with the record.
    static func check(_ question: String, settings: [String], _ answer: [String]) throws {
        try add(question, settings: settings, answer)
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("EngineAnswers.json")
        let recorded = try #require(try JSONDecoder().decode(Record.self, from: Data(contentsOf: file)).answers[question], "\(question) has no record")
        #expect(recorded.settings == settings, "\(question)")
        #expect(recorded.answer == answer, "\(question)")
    }

    static func add(_ question: String, settings: [String], _ answer: [String]) throws {
        try #require(!settings.isEmpty && !answer.isEmpty && !(settings + answer).contains(""), "\(question) is empty")
        let file = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("answers.jsonl")
        if !FileManager.default.fileExists(atPath: file.path) { try Data().write(to: file) }
        let handle = try FileHandle(forWritingTo: file)
        try handle.seekToEnd()
        try handle.write(contentsOf: try JSONEncoder().encode(Line(question: question, settings: settings, answer: answer)) + Data("\n".utf8))
        try handle.close()
    }
}
#endif
