// Search as the reference surface runs it: matches that wrap, and a search that never holds its caller.
import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

extension Pane {
    /// Search from a test that has no async context.
    func search(_ needle: String) throws -> SearchResult {
        let done = DispatchSemaphore(value: 0)
        let box = ResultBox()
        Task.detached {
            do { box.value = .success(try await self.search(needle)) } catch { box.value = .failure(error) }
            done.signal()
        }
        done.wait()
        return try box.value!.get()
    }
}

private final class ResultBox: @unchecked Sendable {
    var value: Result<SearchResult, Error>?
}

@Suite("Search matches and threads")
struct SearchReferenceTests {
    private func pane(_ text: String, cols: UInt16, rows: UInt16 = 6, probe: ExecutorProbe? = nil) throws -> Pane {
        var switches = PaneTestSwitches()
        switches.probe = probe
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: cols, rows: rows, switches: switches)
        pane.writeOutput(text)
        return pane
    }

    // The renderer marks a match on every row it covers (terminal/render.zig, highlights).
    @Test func aMatchAcrossSoftWrapsIsMarkedOnEachRowAndReadAsOneLine() throws {
        let pane = try pane("abcneedle needle", cols: 5)
        defer { pane.close(grace: 0) }
        let result = try pane.search("needle needle")
        #expect(result.total == 1)
        #expect(result.selectedText == "needle needle")
        #expect(result.viewportMatches == [
            SearchMatch(row: 0, startColumn: 3, endColumn: 4), SearchMatch(row: 1, startColumn: 0, endColumn: 4),
            SearchMatch(row: 2, startColumn: 0, endColumn: 4), SearchMatch(row: 3, startColumn: 0, endColumn: 0)
        ])
    }

    @Test func aMatchCutByTheViewportIsMarkedOnTheRowsThatShow() throws {
        let pane = try pane("abcneedle\r\n1\r\n2\r\n3", cols: 5, rows: 4)
        defer { pane.close(grace: 0) }
        #expect(try pane.search("needle").viewportMatches == [SearchMatch(row: 0, startColumn: 0, endColumn: 3)])
        try pane.scrollToTop()
        pane.writeOutput("\r\n4\r\n5")
        #expect(try pane.search("needle").viewportMatches == [
            SearchMatch(row: 0, startColumn: 3, endColumn: 4), SearchMatch(row: 1, startColumn: 0, endColumn: 3)
        ])
    }

    @Test func aMatchCutByTheLastRowIsMarkedToTheEndOfIt() throws {
        let pane = try pane("1\r\nabcneedle\r\n2\r\n3\r\n4", cols: 5, rows: 2)
        defer { pane.close(grace: 0) }
        try pane.scrollToTop()
        #expect(try pane.search("needle").viewportMatches == [SearchMatch(row: 1, startColumn: 3, endColumn: 4)])
    }

    @Test func aMatchJustOutsideTheViewportIsNotMarked() throws {
        let pane = try pane("needle\r\n1\r\n2\r\n3\r\nneedle", cols: 8, rows: 2)
        defer { pane.close(grace: 0) }
        try pane.core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA,
                                                                   value: .init(delta: -1)))
        try #require(try pane.capture().text == ["2", "3"])
        #expect(try pane.search("needle").viewportMatches.isEmpty)
    }

    @MainActor @Test func aSearchLeavesTheMainActorFree() async throws {
        let onMain = Atomic<Int>(0)
        let probe = ExecutorProbe { _ in if pthread_main_np() == 1 { onMain.add(1, ordering: .relaxed) } }
        let pane = try pane((0..<2000).map { "row \($0)" }.joined(separator: "\r\n"), cols: 20, probe: probe)
        defer { pane.close(grace: 0) }
        let search = Task { try await pane.search("row") }
        var turns = 0
        while probe.all.isEmpty { turns += 1; await Task.yield() }
        #expect(turns > 0)
        #expect(try await search.value.total == 2000)
        #expect(probe.all.count > 1)
        #expect(onMain.load(ordering: .relaxed) == 0)
    }

    @Test func aCancelledSearchStops() async throws {
        let probe = ExecutorProbe()
        let pane = try pane((0..<2000).map { "row \($0)" }.joined(separator: "\r\n"), cols: 20, probe: probe)
        defer { pane.close(grace: 0) }
        let search = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await pane.search("row")
        }
        await #expect(throws: CancellationError.self) { try await search.value }
        #expect(probe.all.isEmpty)
    }
}
