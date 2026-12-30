#if YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

/// What opens and closes again in a window with panes on YEN's own engine leaves no memory behind.
/// Group `6a` of the person checks does the same on the screen (`EPV-memory-leaks`).
@MainActor
@Suite(.serialized)
struct DirectMemoryTests: DirectAppTests {
    enum Part: CaseIterable { case split, palette, sidebar, settings }

    /// Two of these hold each other, so `leaks` must name them, or it did not look.
    private final class KnownLeak { var other: KnownLeak? }

    /// A call of its own, because a pointer in the frame of a running function would still name them.
    @inline(never) private static func leakOnce() {
        let first = KnownLeak(), second = KnownLeak()
        (first.other, second.other) = (second, first)
    }

    let app: YEN.App

    init() throws { app = try Self.testedApp() }

    private func openAndClose(_ part: Part, in controller: TerminalController) async throws {
        switch part {
        case .split:
            let pane = try await split(controller)
            controller.closeSurface(pane, withConfirmation: false)
            try #require(await until { controller.surfaceTree.map(\.id).count == 1 && controller.focusedSurface?.window != nil })
        case .palette:
            for shown in [true, false] {
                try act(.toggleCommandPalette, in: controller.focusedSurface)
                try #require(await until { views(controller.window?.contentView).contains { ($0 as? NSTextField)?.isEditable == true } == shown })
            }
        case .sidebar:
            for shown in [true, false] {
                TabSidebarController.shared.toggle(in: controller.window)
                for case let panel as TabSidebarPanel in NSApp.windows where panel.hidesOnDeactivate {
                    // macOS hides it from an app that is not the active one, which the tool never is.
                    panel.hidesOnDeactivate = false
                    panel.orderFront(nil)
                }
                try #require(await until { NSApp.windows.contains { $0 is TabSidebarPanel && $0.isVisible } == shown })
            }
        case .settings:
            SettingsController.shared.toggleVisibility()
            try #require(await until { SettingsController.shared.window?.isVisible == true })
            SettingsController.shared.window?.performClose(nil)
            try #require(await until { SettingsController.shared.window == nil })
        }
    }

    private func leaks() async throws -> (bytes: Int, own: Set<String>, text: String) {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data().write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let tool = Process()
        tool.executableURL = URL(fileURLWithPath: "/usr/bin/leaks")
        tool.arguments = ["\(getpid())"]
        tool.standardOutput = try FileHandle(forWritingTo: file)
        try tool.run()
        while tool.isRunning { try await Task.sleep(for: .milliseconds(50)) }
        let text = try String(contentsOf: file, encoding: .utf8)
        let total = try #require(text.firstMatch(of: /(\d+) leaks? for (\d+) total leaked bytes/), "\(text.suffix(400))")
        // An old pointer on a stack can hide one of the planted pairs from the first reading, so they do not count.
        let planted = text.matches(of: #/\((\d+) bytes\) ROOT CYCLE: <DirectMemoryTests\.KnownLeak /#).compactMap { Int($0.1) }
        #expect(!planted.isEmpty)
        let own = text.matches(of: /\b(?:YEN|YenVT)\.[A-Za-z0-9_.]+/).map { String($0.output) }
        return (try #require(Int(total.2)) - planted.reduce(0, +), Set(own), text)
    }

    @Test(arguments: Part.allCases) func whatOpensAndClosesLeavesNoMemoryBehind(_ part: Part) async throws {
        try configure("undo-timeout = 1s")
        SettingsController.shared.tabSidebarEnabled = true
        TabSidebarController.shared.setPresentationMode(.transient)
        Self.leakOnce()
        let controller = try await open()
        defer { close(controller) }
        for _ in 0..<10 { try await openAndClose(part, in: controller) }
        try await Task.sleep(for: .seconds(3))
        let ten = try await leaks()
        for _ in 10..<50 { try await openAndClose(part, in: controller) }
        try await Task.sleep(for: .seconds(3))
        let fifty = try await leaks()
        print("LEAKS \(part) \(ten.bytes) > \(fifty.bytes) own \(fifty.own.sorted())")
        #expect(fifty.own.isEmpty)
        #expect(fifty.bytes <= ten.bytes, "\(fifty.text)")
    }
}
#endif
