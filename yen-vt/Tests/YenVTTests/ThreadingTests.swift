// Every library call on one terminal runs on its terminal queue. The thread
// sanitizer run of this suite records whether two threads ever touched one
// handle at once; the gated negative control below makes them do so.
import Darwin
import Dispatch
import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

@Suite("One executor per terminal")
struct ThreadingTests {
    @Test func offQueueCallIsRefused() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        #expect(throws: VTError.offExecutor(call: "probe")) {
            try pane.core.onQueue("probe") { _ in () }
        }
        let onQueue = try pane.core.perform { _ in try pane.core.onQueue("probe") { _ in true } }
        #expect(onQueue)
    }

    // Output, capture, keys, mouse, search and resize from many threads at
    // once. Correct results here and no report under the thread sanitizer
    // are the evidence that the queue serializes every call.
    @Test func concurrentUseFromManyThreads() throws {
        let pane = try Fixture.pane(Fixture.command("exec /usr/bin/yes concurrent"), cols: 40, rows: 10)
        defer { pane.close() }
        try #require(waitUntil { pane.bytesRead > 0 })
        let start = pane.bytesRead
        let errors = ErrorBox()
        DispatchQueue.concurrentPerform(iterations: 64) { i in
            do {
                switch i % 6 {
                case 0: pane.writeOutput("line \(i)\r\n")
                case 1: _ = try pane.capture()
                case 2: try pane.send(key: KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 0x61))
                case 3: _ = try pane.search("concurrent")
                case 4: try pane.resize(cols: UInt16(40 + i % 3), rows: 10)
                default: _ = try pane.selectionText()
                }
            } catch {
                errors.add(error)
            }
        }
        #expect(errors.all.isEmpty)
        #expect(waitUntil { pane.bytesRead > start })
    }

    /// Negative control for the sanitizer run. The library is not built with
    /// the sanitizer, so the sanitizer sees races only in this package's own
    /// state; here two threads bypass the terminal queue and update the
    /// effect counters that the callbacks update on it. Only the runner
    /// enables this test, in a separate sanitizer run that must report a race.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["YEN_VT_TSAN_NEGATIVE"] == "1"))
    func negativeControlBypassingTheQueueRaces() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        let effects = pane.effects
        // A relaxed flag staggers the writers without establishing happens-before.
        // Overlapping Dictionary insertions can trap before TSan reports the race.
        final class Progress: Sendable { let wrote = Atomic<Bool>(false) }
        let progress = Progress()
        Thread.detachNewThread {
            effects.saw("negative-control")
            progress.wrote.store(true, ordering: .relaxed)
        }
        try #require(waitUntil { progress.wrote.load(ordering: .relaxed) })
        effects.saw("negative-control")
    }
}

final class ErrorBox: @unchecked Sendable {
    private let lock = NSLock()
    private var errors: [Error] = []
    func add(_ e: Error) { lock.lock(); errors.append(e); lock.unlock() }
    var all: [Error] { lock.lock(); defer { lock.unlock() }; return errors }
}
