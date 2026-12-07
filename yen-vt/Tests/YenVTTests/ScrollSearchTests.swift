// Scrollback limits set explicitly, the library's memory report, and search
// that feeds on the terminal queue and ticks off it.
import Foundation
import Testing
@testable import YenVT

private func lines(_ n: Int, prefix: String = "row") -> String {
    (0..<n).map { "\(prefix) \($0)" }.joined(separator: "\r\n")
}

@Suite("Scrollback and memory")
struct ScrollbackTests {
    @Test func limitsAreSetExplicitly() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 40, rows: 10)
        defer { pane.close() }
        #expect(try pane.scrollbackMaxBytes() == ScrollbackLimits.reference.maxBytes)
        pane.writeOutput(lines(5000))
        let rows = try pane.scrollbackRows()
        #expect(rows > 4000, "kept \(rows) rows")
        let memory = try pane.memory()
        #expect(memory.residentBytes > 0)
    }

    // Negative control: the library's default byte limit keeps about one
    // page, so the check above fails when the pane leaves it in place.
    @Test func negativeControlDefaultLimitKeepsLittle() throws {
        let launch = Fixture.command("sleep 10")
        let config = PaneConfiguration(launch: launch, cols: 40, rows: 10,
                                       scrollback: ScrollbackLimits(maxBytes: 10_000, maxLines: nil),
                                       identity: Fixture.identity, label: "test")
        let pane = try Pane(configuration: config, sink: EventRecorder().sink)
        defer { pane.close() }
        pane.writeOutput(lines(5000))
        let rows = try pane.scrollbackRows()
        #expect(rows < 4000, "kept \(rows) rows")
    }

    @Test func viewportScrollsThroughHistory() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 40, rows: 5)
        defer { pane.close() }
        pane.writeOutput(lines(100))
        try pane.scrollToTop()
        #expect(try pane.capture().text[0] == "row 0")
        try pane.scrollToBottom()
        #expect(try pane.capture().text.last == "row 99")
    }
}

@Suite("Search")
struct SearchTests {
    @Test func findsMatchesInScrollback() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 40, rows: 5)
        defer { pane.close() }
        pane.writeOutput(lines(300) + "\r\nneedle here\r\n" + lines(10, prefix: "tail"))
        pane.writeOutput("\r\nneedle again")
        let result = try pane.search("needle")
        #expect(result.total == 2)
        #expect(result.selectedText == "needle")
        #expect(result.ticks > 0)
        #expect(result.feeds > 0)
        #expect(result.viewportMatches.count == 1)
        #expect(try pane.search("absent-text").total == 0)
    }
}
