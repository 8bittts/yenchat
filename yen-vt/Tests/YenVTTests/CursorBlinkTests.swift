import Foundation
import Synchronization
import Testing
@testable import YenVT

/// Ghostty flips the cursor every 600 ms while the surface has focus (renderer/Thread.zig cursorTimerCallback).
struct CursorBlinkTests {
    private final class Screen: Sendable {
        let phases = Mutex<[Bool]>([])
        let worker = Mutex<RenderWorker?>(nil)
        private let ticks = DispatchQueue(label: "test.display")

        func start(_ pane: Pane) {
            let made = RenderWorker(pane: pane, requestDisplay: { [weak self] in
                self?.ticks.async { [weak self] in _ = self?.worker.withLock { $0 }?.offer() }
            }, failed: { Issue.record("\($0)") }, draw: { [weak self] frame, complete in
                self?.phases.withLock { $0.append(frame.cursorBlinkOn) }
                complete(nil)
            })
            worker.withLock { $0 = made }
            made.request()
        }

        func stop() { worker.withLock { $0 }?.stop() }
    }

    private func shown(_ style: String, focused: Bool, until done: ([Bool]) -> Bool) throws -> [Bool] {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        pane.writeOutput(style)
        try pane.focus(focused)
        let screen = Screen()
        screen.start(pane)
        defer { screen.stop() }
        _ = waitUntil(5) { done(screen.phases.withLock { $0 }) }
        return screen.phases.withLock { $0 }
    }

    @Test func aBlinkingCursorGoesAndComesBackWithoutOutput() throws {
        let phases = try shown("\u{1b}[1 q", focused: true) { $0.contains(false) && $0.last == true }
        #expect(phases.first == true)
        #expect(phases.contains(false) && phases.last == true, "\(phases)")
    }

    @Test(arguments: [("\u{1b}[2 q", true), ("\u{1b}[1 q", false), ("\u{1b}[1 q\u{1b}[?25l", true)])
    func aCursorThatCannotBlinkAsksForNoFrame(style: String, focused: Bool) throws {
        let start = ContinuousClock.now
        let phases = try shown(style, focused: focused) { _ in ContinuousClock.now - start > .seconds(2) }
        #expect(phases.allSatisfy { $0 } && phases.count <= 2, "\(phases)")
    }
}

extension CursorBlinkTests {
    @Test func thePhaseFollowsTheTimeSinceTheCursorWasShown() {
        let blink = CursorBlink()
        let start = DispatchTime.now()
        blink.restart(at: start)
        for (milliseconds, on, until) in [(0, true, 600), (599, true, 600), (600, false, 1200), (1200, true, 1800)] {
            let phase = blink.phase(at: start + .milliseconds(milliseconds))
            #expect(phase.on == on && phase.until == start + .milliseconds(until), "after \(milliseconds) ms")
        }
    }

    // termio/Termio.zig processOutputLocked and renderer/Thread.zig .focus.
    @Test func outputAndFocusShowTheCursorAtOnce() throws {
        let pane = try Fixture.pane(Fixture.command("read -r line; printf done; exec /bin/sleep 60"))
        defer { pane.close() }
        let old = DispatchTime.now() - .seconds(60)
        pane.blink.restart(at: old)
        try pane.focus(false)
        #expect(pane.blink.phase(at: old).until == old + .milliseconds(600))
        try pane.focus(true)
        #expect(pane.blink.phase(at: old + .seconds(1)).on, "Focus left the old phase")
        pane.blink.restart(at: old)
        _ = try pane.paste("x\n", allowUnsafe: true)
        #expect(waitUntil(5) { pane.blink.phase(at: old + .milliseconds(700)).on })
    }
}
