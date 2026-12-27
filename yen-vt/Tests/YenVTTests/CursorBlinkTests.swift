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
