import AppKit
import Synchronization
import Testing
@testable import YenVT

/// Stands in for a terminal that the kernel gives late.
private final class SlowStart: Sendable {
    private let gate = DispatchSemaphore(value: 0)
    private let reached = Mutex(false)
    private let error: VTError?

    init(error: VTError? = nil) { self.error = error }

    var isWaiting: Bool { reached.withLock { $0 } }
    func finish() { gate.signal() }

    @MainActor func hold(_ host: HostFixture) {
        host.pane.testSwitches.beforeStart = { [self] in
            reached.withLock { $0 = true }
            _ = gate.wait(timeout: .now() + 6)
            if let error { throw error }
        }
    }
}

@MainActor
struct HostStartTests {
    private func elapsed(_ body: () throws -> Void) rethrows -> Duration { try ContinuousClock().measure(body) }

    @Test func aSlowStartHoldsNeitherTheAppNorAnotherPane() async throws {
        let slow = SlowStart()
        let host = try HostFixture("read -r line; stty size; echo \"got $line\"")
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        _ = host.pane.resize(to: CGSize(width: 404, height: 204), scale: 2)
        #expect(elapsed { host.pane.start() } < .seconds(3))
        try #require(await host.until { slow.isWaiting })

        let other = try HostFixture("printf OTHER; sleep 60")
        defer { other.pane.close() }
        other.pane.start()
        #expect(await other.until { other.pane.text(visibleOnly: false).contains("OTHER") })

        // What the person does before the child exists still reaches it.
        let early = elapsed {
            _ = host.pane.resize(to: CGSize(width: 804, height: 404), scale: 2)
            host.pane.setFocused(false)
            host.pane.setFocused(true)
            for character in "early\r" { host.pane.pane?.write(Array(String(character).utf8)) }
        }
        #expect(early < .seconds(3))
        #expect(!host.pane.processExited && host.pane.foregroundPID == nil && host.pane.ttyName == nil)
        let grid = try #require(host.pane.pane).geometry
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        let text = host.pane.text(visibleOnly: false)
        #expect(text.contains("got early"))
        #expect(text.contains("\(grid.rows) \(grid.cols)"))
    }

    @Test func aPaneCanCloseBeforeItsChildExists() async throws {
        let slow = SlowStart()
        let host = try HostFixture("sleep 60")
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        let pane = try #require(host.pane.pane)
        #expect(elapsed { host.pane.close() } < .seconds(3))
        #expect(host.pane.view.subviews.isEmpty)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(host.closed.isEmpty)
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        #expect(pane.childPID > 0 && kill(pane.childPID, 0) == -1 && errno == ESRCH)
    }

    @Test func aStartThatFailsLateIsReportedOnce() async throws {
        let slow = SlowStart(error: .host("no terminal"))
        let host = try HostFixture("true")
        slow.hold(host)
        #expect(host.pane.start() != nil)
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        #expect(host.recorder.events.filter { if case .launchFailed(let text) = $0 { text.contains("no terminal") } else { false } }.count == 1)
        #expect(host.pane.pane == nil && host.pane.view.subviews.isEmpty)
        host.pane.close()
        #expect(host.closed == [true])
    }

    @Test func aClosedPaneWhoseStartFailsReportsItsClose() async throws {
        let slow = SlowStart(error: .host("no terminal"))
        let host = try HostFixture("true")
        slow.hold(host)
        host.pane.start()
        host.pane.close()
        #expect(host.closed.isEmpty)
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        #expect(!host.recorder.events.contains { if case .launchFailed = $0 { true } else { false } })
    }

    /// The engine counts from the end of the start (src/termio/Exec.zig threadEnter).
    @Test func theRunTimeLeavesOutASlowStart() async throws {
        let slow = SlowStart()
        let host = try HostFixture("true")
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        let start = ContinuousClock.now
        host.pane.start()
        try? await Task.sleep(for: .seconds(2))
        let waited = ContinuousClock.now - start
        slow.finish()
        #expect(await host.until { host.closed == [true] })
        let total = ContinuousClock.now - start
        let runtime = host.recorder.events.compactMap { if case .childExited(_, let time) = $0 { time } else { nil } }
        #expect(runtime.count == 1 && .milliseconds(runtime.first ?? .max) <= total - waited)
    }
}
