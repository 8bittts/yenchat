import Foundation
import Synchronization
import Testing
@testable import YenVT

struct RenderWorkerTests {
    private final class Display: Sendable {
        let wake = DispatchSemaphore(value: 0)
        let failed = DispatchSemaphore(value: 0)
        let drawn = DispatchSemaphore(value: 0)
        let last = Mutex<String?>(nil)
        let completion = Mutex<RenderWorker.Completion?>(nil)

        func worker(_ pane: Pane) -> RenderWorker {
            RenderWorker(pane: pane, requestDisplay: { [wake] in wake.signal() },
                         failed: { [failed] _ in failed.signal() }) { [self] frame, finish in
                #expect(!Thread.isMainThread)
                #expect(!frame.held)
                last.withLock { $0 = frame.text.first }
                completion.withLock { $0 = finish }
                drawn.signal()
            }
        }

        func next() throws -> RenderWorker.Completion {
            try #require(drawn.wait(timeout: .now() + 3) == .success)
            return try #require(completion.withLock { $0 })
        }

        func frame() throws -> String {
            let finish = try next()
            let text = try #require(last.withLock { $0 })
            finish(nil)
            return text
        }

        func tick(_ worker: RenderWorker) throws {
            try #require(wake.wait(timeout: .now() + 3) == .success)
            try #require(worker.offer())
        }
    }

    @Test func shellOutputWakesIdleDisplay() throws {
        let pane = try Fixture.pane(Fixture.command("stty -echo; printf READY; while read -r line; do printf '%s' $line; done"))
        defer { pane.close() }
        try #require(try waitUntil { try pane.screenText().contains("READY") })
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        #expect(try display.frame() == "READY")
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        try pane.type("a")
        #expect(try display.frame() == "READYa")
        worker.stop()
        try pane.type("b")
        try #require(try waitUntil { try pane.screenText().contains("READYab") })
        #expect(display.drawn.wait(timeout: .now() + 0.1) == .timedOut)
        #expect(!worker.offer())
    }

    @Test func geometryAndSelectionWakeQuietPane() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        pane.writeOutput("word")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        let first = try display.next()
        try pane.resize(cols: 50, rows: 10)
        first(nil)
        try display.tick(worker)
        let resized = try display.next()
        try pane.selectionGesture(.press, x: 1, y: 1, timeNs: 100)
        resized(nil)
        try display.tick(worker)
        let pressed = try display.next()
        try pane.selectionGesture(.drag, x: 25, y: 1, timeNs: 200)
        pressed(nil)
        try display.tick(worker)
        _ = try display.frame()
    }

    @Test func delayedCommandCoalescesAndRetriesOnce() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        pane.writeOutput("first")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        let first = try display.next()
        for i in 1...100 {
            pane.writeOutput("\rupdate \(i)")
            worker.request()
        }
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        #expect(!worker.offer())
        first(nil)
        try display.tick(worker)
        let second = try display.next()
        #expect(display.last.withLock { $0 } == "update 100")
        first(nil)
        second(VTError.host("command failed"))
        try #require(display.failed.wait(timeout: .now() + 3) == .success)
        try display.tick(worker)
        let retry = try display.next()
        retry(VTError.host("retry failed"))
        try #require(display.failed.wait(timeout: .now() + 3) == .success)
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        #expect(display.drawn.wait(timeout: .now()) == .timedOut)
    }

    @Test func heldFrameWakesAtDeadline() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 0.5)
        defer { pane.close() }
        pane.writeOutput("\u{1b}[?2026hwaiting")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        #expect(try display.frame() == "waiting")
        #expect(pane.renderHoldTimeouts == 1)
    }
    @Test func failedSubmissionDiscardsBacking() throws {
        let store = FrameStore<Int>()
        let first = try store.encode { $0 = 1 }
        #expect(throws: VTError.self) { try store.encode { $0 = 2 } }
        #expect(store.finish(first, success: true))
        let second = try store.encode { #expect($0 == 1) }
        #expect(!store.finish(first, success: true))
        #expect(store.finish(second, success: false))
        let third = try store.encode { #expect($0 == nil) }
        #expect(store.finish(third, success: true))
    }
}
