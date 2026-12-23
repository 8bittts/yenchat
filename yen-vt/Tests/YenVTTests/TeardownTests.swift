// What must stay valid while a pane goes away: the context its terminal's
// callbacks read, and the pty descriptor its dispatch sources monitor.
import Darwin
import Dispatch
import Foundation
import Testing
@testable import YenVT

@Suite("Teardown")
struct TeardownTests {
    // The terminal reaches its effect context through a raw pointer, and a
    // reader that is still handing the terminal bytes keeps the terminal
    // alive past its pane. So the context lives as long as the terminal.
    @Test func callbackContextLivesAsLongAsTheTerminal() throws {
        var pane: Pane? = try Fixture.pane(Fixture.command("sleep 10"))
        var core: TerminalCore? = pane?.core
        weak let context = pane?.effects
        pane?.close(grace: 0)
        pane = nil
        #expect(context != nil)
        // A bell parsed now runs the callback against that context.
        if context != nil {
            core?.write(Array("\u{07}".utf8))
            #expect(core?.perform { _ in context?.effectsSeen["bell"] } == 1)
        }
        core = nil
        #expect(waitUntil { context == nil })
    }

    // A host force-closes a pane whose child floods effect sequences and
    // drops it at once, while the reader may still be parsing its last chunk.
    @Test func forceClosingAFloodingPaneThenDroppingIt() throws {
        let script = #"while :; do printf '\a\a\a\a\a\a\a\a\a\a\a\a\a\a\a\a\e[c\e[c\e[c\e[c\e]2;t\a'; done"#
        for _ in 0..<40 {
            var pane: Pane? = try Fixture.pane(Fixture.command(script))
            #expect(waitUntil { (pane?.bytesRead ?? 0) > 20_000 })
            pane?.close(grace: 0)
            pane = nil
        }
    }

    // The pane wires the reply path before it starts the reader, so the
    // process hands over nothing until it is told to.
    @Test func nothingIsReadBeforeTheReaderStarts() throws {
        let got = Tally()
        let process = try PTYProcess(
            spec: Fixture.command("print early; sleep 5"), geometry: Self.geometry, label: "test",
            onOutput: { got.add($0.count) }, onEnd: {}, onExit: { _ in })
        defer { process.terminate(grace: 0) }
        usleep(400_000)
        #expect(got.value == 0)
        process.startReading()
        #expect(waitUntil { got.value > 0 })
    }

    // dispatch_source_create(3): a monitored descriptor may be closed only
    // after the source's cancel handler has run. While the reader is still
    // inside its handler, the descriptor stays open.
    @Test func descriptorStaysOpenWhileTheReaderIsInItsHandler() throws {
        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let calls = Tally()
        let process = try PTYProcess(
            spec: Fixture.command("print hold; sleep 5"), geometry: Self.geometry, label: "test",
            onOutput: { _ in
                guard calls.add(1) == 1 else { return }
                entered.signal()
                release.wait()
            }, onEnd: {}, onExit: { _ in })
        process.startReading()
        #expect(entered.wait(timeout: .now() + 10) == .success)
        process.terminate(grace: 0)
        #expect(process.descriptorIsOpen)
        release.signal()
        #expect(waitUntil { !process.descriptorIsOpen })
    }

    static let geometry = Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16)

    /// Negative control for the runner's strict-libdispatch runs: close a
    /// descriptor that a read source still monitors. With LIBDISPATCH_STRICT
    /// set, libdispatch traps on it. The runner requires that trap, so a
    /// system that stopped honoring the variable cannot pass for a clean run.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["YEN_VT_STRICT_NEGATIVE"] == "1"))
    func negativeControlClosingAMonitoredDescriptorTraps() throws {
        var fds: [Int32] = [0, 0]
        try #require(pipe(&fds) == 0)
        let registered = DispatchSemaphore(value: 0)
        let source = DispatchSource.makeReadSource(fileDescriptor: fds[0],
                                                   queue: DispatchQueue(label: "yen-vt.test.strict"))
        source.setEventHandler {}
        source.setRegistrationHandler { registered.signal() }
        source.resume()
        try #require(registered.wait(timeout: .now() + 5) == .success)
        try FileHandle.standardError.write(contentsOf: Data("VT control closing registered descriptor\n".utf8))
        close(fds[0])
        // The vanished event arrives on a libdispatch thread.
        usleep(500_000)
        try FileHandle.standardError.write(contentsOf: Data("VT control survived descriptor close\n".utf8))
        source.cancel()
        close(fds[1])
    }
}

private final class Tally: @unchecked Sendable {
    private let lock = NSLock()
    private var total = 0

    @discardableResult
    func add(_ n: Int) -> Int {
        lock.lock()
        defer { lock.unlock() }
        total += n
        return total
    }

    var value: Int { add(0) }
}
