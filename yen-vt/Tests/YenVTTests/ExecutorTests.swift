// The executor of each call a guide rule places: the render state takes the
// terminal queue only for begin_update (guide-rendering), and search takes it
// only to feed (guide-search). A probe notes each call where it is made; the
// negative controls move one call to the wrong side and the rule catches it.
import Foundation
import Testing
@testable import YenVT

/// Calls that must run on the terminal queue, and calls that must not.
private let onQueue: Set<String> = ["begin_update", "search_feed"]
private let offQueue: Set<String> = ["end_update", "clean", "search_tick"]

/// Each record that breaks the rule, as "<call> on|off the queue".
func executorViolations(_ records: [ExecutorProbe.Record]) -> [String] {
    records.compactMap { r in
        if onQueue.contains(r.call) && !r.onTerminalQueue { return "\(r.call) off the queue" }
        if offQueue.contains(r.call) && r.onTerminalQueue { return "\(r.call) on the queue" }
        return nil
    }
}

private func probedPane(_ edit: (inout PaneTestSwitches) -> Void = { _ in }) throws -> (Pane, ExecutorProbe) {
    let probe = ExecutorProbe()
    var switches = PaneTestSwitches()
    switches.probe = probe
    edit(&switches)
    return (try Fixture.pane(Fixture.command("sleep 10"), cols: 40, rows: 5, switches: switches), probe)
}

private func calls(_ probe: ExecutorProbe, _ name: String) -> Int {
    probe.all.filter { $0.call == name }.count
}

@Suite("Executors of render-state and search calls")
struct ExecutorTests {
    @Test func renderStateCallsRunOnTheirExecutors() throws {
        let (pane, probe) = try probedPane()
        defer { pane.close() }
        pane.writeOutput("one\r\ntwo")
        _ = try pane.capture()
        _ = try pane.capture()
        #expect(calls(probe, "begin_update") == 2)
        #expect(calls(probe, "end_update") == 2)
        #expect(calls(probe, "clean") == 2)
        #expect(executorViolations(probe.all) == [])
    }

    // Negative control: end_update moved inside the terminal queue is caught.
    @Test func negativeControlEndUpdateOnTheQueueIsCaught() throws {
        let (pane, probe) = try probedPane { $0.endUpdateOnTerminalQueue = true }
        defer { pane.close() }
        pane.writeOutput("one")
        let frame = try pane.capture()
        #expect(frame.text[0] == "one")
        #expect(executorViolations(probe.all) == ["end_update on the queue"])
    }

    @Test func searchTicksOffTheQueueAndFeedsOnIt() throws {
        let (pane, probe) = try probedPane()
        defer { pane.close() }
        pane.writeOutput((0..<300).map { "row \($0)" }.joined(separator: "\r\n") + "\r\nneedle")
        let result = try pane.search("needle")
        #expect(result.total == 1)
        #expect(calls(probe, "search_tick") == result.ticks)
        #expect(calls(probe, "search_feed") == result.feeds)
        #expect(result.ticks > 0 && result.feeds > 0)
        #expect(executorViolations(probe.all) == [])
    }

    // Negative control: a tick on the terminal queue is caught.
    @Test func negativeControlSearchTickOnTheQueueIsCaught() throws {
        let (pane, probe) = try probedPane { $0.searchTickOnTerminalQueue = true }
        defer { pane.close() }
        pane.writeOutput("needle")
        let result = try pane.search("needle")
        #expect(result.total == 1)
        let violations = executorViolations(probe.all)
        #expect(!violations.isEmpty)
        #expect(Set(violations) == ["search_tick on the queue"])
    }
}
