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
        weak var context = pane?.effects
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

    /// Negative control for the runner's strict-libdispatch runs: close a
    /// descriptor that a read source still monitors. With LIBDISPATCH_STRICT
    /// set, libdispatch traps on it. The runner requires that trap, so a
    /// system that stopped honoring the variable cannot pass for a clean run.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["YEN_VT_STRICT_NEGATIVE"] == "1"))
    func negativeControlClosingAMonitoredDescriptorTraps() {
        var fds: [Int32] = [0, 0]
        #expect(pipe(&fds) == 0)
        let source = DispatchSource.makeReadSource(fileDescriptor: fds[0],
                                                   queue: DispatchQueue(label: "yen-vt.test.strict"))
        source.setEventHandler {}
        source.resume()
        close(fds[0])
        // The vanished event arrives on a libdispatch thread.
        usleep(500_000)
        source.cancel()
        close(fds[1])
    }
}
