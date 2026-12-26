import Dispatch
import Testing
@testable import YenVT

struct HoldCounterTests {
    @Test func concurrentReadersObserveEveryExpiredHold() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: 4, holdTimeout: 0)
        defer { pane.close() }
        let ready = DispatchSemaphore(value: 0)
        let readers = DispatchGroup()
        readers.enter()
        DispatchQueue.global().async {
            defer { readers.leave() }
            var previous = pane.renderHoldTimeouts
            ready.signal()
            for _ in 0..<100_000 {
                let current = pane.renderHoldTimeouts
                if current < previous || current > 50 {
                    Issue.record("Hold counter left the expected range")
                    return
                }
                previous = current
            }
        }
        try #require(ready.wait(timeout: .now() + 5) == .success)
        for _ in 0..<50 {
            pane.writeOutput("\u{1B}[?2026h")
            _ = try pane.capture()
        }
        #expect(readers.wait(timeout: .now() + 5) == .success)
        #expect(pane.renderHoldTimeouts == 50)
    }
}
