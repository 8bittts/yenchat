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

    @Test func returningToAPacedPaneWithoutDisplayTicks() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let target = PaneOutput<Int>(request: pane.display.resume)
        let wake = DispatchSemaphore(value: 0)
        target.show(scale: 1, acquire: { 1 }) { _, _, _, complete in complete(nil) }
        let worker = RenderWorker(pane: pane, requestDisplay: { wake.signal() },
            failed: { _ in Issue.record("Unexpected display failure") }, draw: target.draw)
        defer { worker.stop() }
        try #require(wake.wait(timeout: .now() + 3) == .success)
        target.hide()
        pane.writeOutput("while hidden")
        let drawn = DispatchSemaphore(value: 0)
        target.show(scale: 2, acquire: { 2 }) { frame, scale, destination, complete in
            #expect(frame.text.first == "while hidden")
            #expect(scale == 2 && destination == 2)
            complete(nil)
            drawn.signal()
        }
        #expect(drawn.wait(timeout: .now() + 3) == .success)
    }

    @Test func shellOutputWakesIdleDisplay() throws {
        let pane = try Fixture.pane(Fixture.command("stty -echo; printf READY; while read -r line; do printf '%s' $line; done"))
        defer { pane.close() }
        try #require(try waitUntil { try pane.screenText().contains("READY") })
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        #expect(try display.frame() == "READY")
        try #require(display.wake.wait(timeout: .now() + 3) == .success)
        #expect(!worker.offer())
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        #expect(display.drawn.wait(timeout: .now() + 0.7) == .timedOut, "An idle pane drew without new output")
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

extension RenderWorkerTests {
    @Test func fastCompletionsStayPacedUntilCleanTick() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"))
        defer { pane.close() }
        let count = Mutex(0)
        let wake = DispatchSemaphore(value: 0)
        let first = DispatchSemaphore(value: 0)
        let worker = RenderWorker(pane: pane, requestDisplay: { wake.signal() },
            failed: { _ in Issue.record("unexpected draw failure") }) { _, finish in
                count.withLock { $0 += 1 }
                finish(nil)
                first.signal()
            }
        defer { worker.stop() }
        try #require(first.wait(timeout: .now() + 3) == .success)
        for _ in 0..<100 {
            Thread.sleep(forTimeInterval: 0.001)
            worker.request()
        }
        #expect(count.withLock { $0 } == 1)
        try #require(wake.wait(timeout: .now() + 1) == .success)
        try #require(worker.offer())
        try #require(wake.wait(timeout: .now() + 1) == .success)
        #expect(!worker.offer())
        #expect(count.withLock { $0 } == 2)
        #expect(wake.wait(timeout: .now() + 0.05) == .timedOut)
    }

    private func checkWake(_ change: (Pane) throws -> Void) throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: 3)
        defer { pane.close() }
        pane.writeOutput("first\r\nsecond\r\nthird\r\nlast")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        let finish = try display.next()
        try change(pane)
        finish(nil)
        try display.tick(worker)
        _ = try display.frame()
    }

    @Test func scrollTopRequestsDisplay() throws { try checkWake { try $0.scrollToTop() } }
    @Test func scrollBottomRequestsDisplay() throws { try checkWake { try $0.scrollToBottom() } }
    @Test func searchRequestsDisplay() throws { try checkWake { _ = try $0.search("first") } }
    @Test func focusRequestsDisplay() throws { try checkWake { try $0.focus(false) } }
    @Test func composedTextRequestsDisplay() throws { try checkWake { try $0.setMarkedText("ka") } }
    @Test func schemeRequestsDisplay() throws { try checkWake { $0.colorScheme = .light } }
}

extension RenderWorkerTests {
    @Test func heldBurstCapturesOnceUntilRelease() throws {
        let probe = ExecutorProbe()
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 5, switches: switches)
        defer { pane.close() }
        pane.writeOutput("\u{1b}[?2026hstart")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        try #require(waitUntil(2) { probe.all.contains { $0.call == "clean" } })
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.003)
            worker.request()
        }
        #expect(probe.all.filter { $0.call == "clean" }.count == 1)
        pane.writeOutput("end\u{1b}[?2026l")
        worker.request()
        #expect(try display.frame() == "startend")
    }
}

extension RenderWorkerTests {
    @Test func heldBurstBeforeFirstCaptureWaitsForRelease() throws {
        let probe = ExecutorProbe()
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), holdTimeout: 5, switches: switches)
        defer { pane.close() }
        pane.writeOutput("\u{1b}[?2026hfirst")
        let display = Display()
        let worker = pane.core.queue.sync {
            let worker = display.worker(pane)
            worker.request()
            return worker
        }
        defer { worker.stop() }
        try #require(waitUntil(2) { probe.all.contains { $0.call == "clean" } })
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        pane.writeOutput("last\u{1b}[?2026l")
        worker.request()
        #expect(try display.frame() == "firstlast")
    }
}

extension RenderWorkerTests {
    @Test func scrollingRefreshesIdleAndPacedFrames() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: 3)
        defer { pane.close() }
        pane.writeOutput("first\r\nsecond\r\nthird\r\nlast")
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }
        #expect(try display.frame() == "second")
        try #require(display.wake.wait(timeout: .now() + 3) == .success)
        #expect(!worker.offer())
        try pane.scrollToTop()
        #expect(try display.frame() == "first")
        try #require(display.wake.wait(timeout: .now() + 3) == .success)
        try pane.scrollToBottom()
        try #require(worker.offer())
        #expect(try display.frame() == "second")
        try #require(display.wake.wait(timeout: .now() + 3) == .success)
        #expect(!worker.offer())
        #expect(display.drawn.wait(timeout: .now()) == .timedOut)
    }

    @Test func persistentDrawableFailureReturnsToIdleAndNewInputCanWakeIt() throws {
        let pane = try Fixture.pane(Fixture.command("stty -echo; printf READY; while read -r line; do printf '%s' $line; done"))
        defer { pane.close() }
        try #require(try waitUntil { try pane.screenText().contains("READY") })
        let display = Display()
        let worker = display.worker(pane)
        defer { worker.stop() }

        for attempt in 0..<3 {
            if attempt > 0 { try display.tick(worker) }
            let finish = try display.next()
            finish(NoPaneDrawable())
            try #require(display.failed.wait(timeout: .now() + 3) == .success)
        }
        #expect(display.wake.wait(timeout: .now() + 0.1) == .timedOut)
        #expect(display.drawn.wait(timeout: .now() + 0.7) == .timedOut)
        try pane.type("after")
        #expect(try display.frame() == "READYafter")
    }
}
