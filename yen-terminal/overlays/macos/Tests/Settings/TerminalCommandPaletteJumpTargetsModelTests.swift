import AppKit
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct TerminalCommandPaletteJumpTargetsModelTests {
    @Test func idlePaletteDoesNotPollTwicePerSecond() async throws {
        var loads = 0
        let model = TerminalCommandPaletteJumpTargetsModel(loadSnapshots: { loads += 1; return [] },
            notificationCenter: NotificationCenter())
        model.start()
        defer { model.stop() }
        try await Task.sleep(for: .milliseconds(900))
        #expect(loads == 1)
    }

    @Test func anOpenPaletteFollowsWindowAndSidebarChanges() async throws {
        let center = NotificationCenter()
        var loads = 0
        let model = TerminalCommandPaletteJumpTargetsModel(loadSnapshots: { loads += 1; return [] },
            notificationCenter: center, refreshInterval: nil)
        model.start()
        model.start()
        #expect(loads == 1)

        for (event, name) in [NSWindow.didBecomeKeyNotification, .yenTabSidebarStateDidChange].enumerated() {
            center.post(name: name, object: nil)
            try await waitUntil { loads == event + 2 }
            #expect(loads == event + 2, "\(name.rawValue)")
        }

        model.stop()
        center.post(name: NSWindow.didBecomeKeyNotification, object: nil)
        try await Task.sleep(for: .milliseconds(50))
        #expect(loads == 3)
    }

    @Test func aClosedPaletteDropsTheRefreshesItQueued() async throws {
        let center = NotificationCenter()
        var loads = 0
        var queued: [@MainActor () -> Void] = []
        let model = TerminalCommandPaletteJumpTargetsModel(loadSnapshots: { loads += 1; return [] },
            notificationCenter: center, scheduleRefresh: { queued.append($0) }, refreshInterval: nil)
        model.start()
        center.post(name: NSWindow.didBecomeKeyNotification, object: nil)
        #expect(queued.count == 1)

        model.stop()
        queued.forEach { $0() }
        #expect(loads == 1)

        // Opened again, the palette loads once for itself and never for the last time it was open.
        model.start()
        defer { model.stop() }
        queued.forEach { $0() }
        try await Task.sleep(for: .milliseconds(50))
        #expect(loads == 2)
    }

    @Test func surfaceTitleAndDirectoryChangesRefreshWithoutPollingAndStopDetaches() async throws {
        let terminal = try sleepingTerminal()
        defer { closeTerminal(terminal) }
        let surface = try #require(terminal.surfaceTree.first)
        var loads = 0
        let model = TerminalCommandPaletteJumpTargetsModel(loadSnapshots: {
            loads += 1
            return TerminalCommandPaletteView.loadJumpTargetSnapshots(controllers: [terminal])
        }, notificationCenter: NotificationCenter(), refreshInterval: nil)
        model.start()
        defer { model.stop() }
        try await waitUntilSteady { loads }

        surface.titleOverride = "Updated title"
        surface.pwd = "/tmp/palette-updated-directory"
        try await waitUntil { model.snapshots.first?.subtitle == "/tmp/palette-updated-directory" }
        #expect(model.snapshots.first?.title == "Updated title")
        #expect(model.snapshots.first?.subtitle == "/tmp/palette-updated-directory")
        try await waitUntilSteady { loads }

        let beforeBurst = loads
        surface.pwd = "/tmp/first-burst-directory"
        surface.pwd = "/tmp/final-burst-directory"
        try await waitUntil { loads > beforeBurst }
        try await Task.sleep(for: .milliseconds(50))
        #expect(loads == beforeBurst + 1)
        #expect(model.snapshots.first?.subtitle == "/tmp/final-burst-directory")

        model.stop()
        surface.titleOverride = "After stop"
        surface.pwd = "/tmp/after-stop"
        try await Task.sleep(for: .milliseconds(100))
        #expect(loads == beforeBurst + 1)
        #expect(model.snapshots.isEmpty)
    }
}
