import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

/// Ghostty's find bar: terminal/search/Thread.zig, Surface.searchCallback and renderer/generic.zig.
struct LiveSearchTests {
    private final class Bar: Sendable {
        let shown = Mutex<[SearchProgress]>([])
        var last: SearchProgress? { shown.withLock { $0.last } }
        func find(_ needle: String, in pane: Pane) -> Bool {
            pane.find.find(needle) { [self] progress in shown.withLock { $0.append(progress) } }
        }
    }

    /// `limit` stops a scan after so many matches, because a real limit needs more output.
    private func pane(_ output: String, rows: UInt16 = 5, limit: Int? = nil) throws -> Pane {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: rows)
        if let limit { (pane.find.limits.matches, pane.find.limits.growth) = (limit, limit) }
        pane.writeOutput(output)
        return pane
    }

    private func marks(_ pane: Pane) throws -> [Int: [SearchHighlight]] {
        let lines = try pane.capture().lines
        return Dictionary(uniqueKeysWithValues: lines.indices.compactMap {
            lines[$0].highlights.isEmpty ? nil : ($0, lines[$0].highlights)
        })
    }

    /// A scan that stops on its first page has no total to report, so only its feeds show that it ran.
    private func rests(_ pane: Pane) throws -> Bool {
        try waitUntil(60) {
            let before = pane.core.perform { _ in pane.find.feeds }
            usleep(300_000)
            return before > 0 && pane.find.isAtRest && pane.core.perform { _ in pane.find.feeds } == before
        }
    }

    @Test func aNeedleCountsAndMarksWithoutChoosingAMatch() throws {
        let pane = try pane("cat one\r\ndog\r\nCat two cat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 3, selected: nil) })
        let marks = try marks(pane)
        #expect(marks[0] == [SearchHighlight(columns: 0...2, selected: false)])
        #expect(marks[1] == nil)
        #expect(Set(marks[2]?.map(\.columns) ?? []) == [0...2, 8...10])
    }

    @Test func nextMovesToOlderMatchesAndScrollsToThem() throws {
        let pane = try pane("cat 1\r\n" + String(repeating: "x\r\n", count: 30) + "cat 2")
        defer { pane.close() }
        let bar = Bar()
        #expect(!pane.find.select(next: true))
        #expect(bar.find("cat", in: pane))
        #expect(pane.find.select(next: true))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 0) })
        #expect(try marks(pane) == [4: [SearchHighlight(columns: 0...2, selected: true),
                                        SearchHighlight(columns: 0...2, selected: false)]])
        #expect(pane.find.select(next: true))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 1) })
        #expect(try pane.capture().text.contains("cat 1"))
        #expect(pane.find.select(next: false))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 0) })
        #expect(try pane.capture().text.contains("cat 2"))
    }

    /// Each cell of a full history matches. Output goes on meanwhile, and the oldest rows still get their marks.
    /// The pane counts at most 50,000, and the scan itself is right without that limit.
    @Test(arguments: [true, false]) func aMillionMatchesAreCountedAndMarkedWhileOutputGoesOn(limited: Bool) throws {
        let row = String(repeating: "a", count: 200)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 200, rows: 5)
        defer { pane.close() }
        if !limited { pane.find.limits = LiveSearch.Limits(checks: 1_000_000_000, matches: 10_000_000, growth: 10_000_000) }
        pane.writeOutput((0..<5200).map { _ in row }.joined(separator: "\r\n") + "\r\n")
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        for line in 1...50 { pane.writeOutput("b\(line) a\r\n") }
        let expected = try pane.screenText().count { $0 == "a" }
        try #require(expected > 1_000_000)
        if limited {
            #expect(try rests(pane) && pane.find.progress.total == nil)
        } else {
            #expect(waitUntil(30) { bar.last?.total == expected })
        }
        try pane.scrollToTop()
        #expect(waitUntil(5) { (try? marks(pane).mapValues { Set($0.map(\.columns)).count }) == [0: 200, 1: 200, 2: 200, 3: 200, 4: 200] })
        #expect(bar.find("b17", in: pane))
        #expect(waitUntil(30) { bar.last == SearchProgress(total: 1, selected: nil) })
    }

    // Each lookup walks the page list on the terminal queue.
    @Test func matchesOfOneRowShareItsLookup() throws {
        let pane = try pane(String(repeating: "a", count: 90))
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 90 })
        let before = pane.core.perform { _ in pane.find.rowLookups }
        let marks = try marks(pane)
        #expect(marks.mapValues { Set($0.map(\.columns)).count } == [0: 20, 1: 20, 2: 20, 3: 20, 4: 10])
        #expect(pane.core.perform { _ in pane.find.rowLookups } - before == 5)
    }

    @Test func marksFollowTheRowsWhenOutputScrolls() throws {
        let pane = try pane("a\r\nb\r\nc\r\nd\r\ncat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        #expect(try marks(pane).keys.sorted() == [4])
        pane.writeOutput("\r\n\r\ncat")
        #expect(try marks(pane).keys.sorted() == [2, 4])
        #expect(waitUntil(5) { bar.last?.total == 2 })
    }

    @Test func aMatchAcrossASoftWrapMarksBothRows() throws {
        let pane = try pane(String(repeating: "x", count: 18) + "cat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        #expect(try marks(pane) == [0: [SearchHighlight(columns: 18...19, selected: false)],
                                    1: [SearchHighlight(columns: 0...0, selected: false)]])
    }

    /// src/terminal/search/terminal.zig feed: each screen has its own matches, and the primary ones come back.
    @Test func theOtherScreenHasItsOwnMatches() throws {
        let pane = try pane("cat\r\ncat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane) && pane.find.select(next: false))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 1) })
        pane.writeOutput("\u{1b}[?1049h\u{1b}[Hcat cat cat")
        #expect(try marks(pane)[0]?.count == 3)
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 3, selected: nil) })
        pane.writeOutput("\u{1b}[?1049l")
        #expect(try marks(pane).keys.sorted() == [0, 1])
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 1) })
    }

    /// src/terminal/search/screen.zig resetIfDimensionsChanged: another size starts the search again.
    @Test func aResizeSearchesTheNewRowsAgain() throws {
        let pane = try pane(String(repeating: "x", count: 18) + "cat\r\ncat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane) && pane.find.select(next: true))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 0) })
        #expect(try marks(pane).keys.sorted() == [0, 1, 2])
        var wider = pane.geometry
        wider.cols = 30
        try pane.fitDisplay(wider)
        #expect(try marks(pane) == [0: [SearchHighlight(columns: 18...20, selected: false)],
                                    1: [SearchHighlight(columns: 0...2, selected: false)]])
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: nil) })
    }

    /// The person reads the chosen match while the program writes: the rows stay, and the index counts on.
    @Test func outputDoesNotMoveTheChosenMatch() throws {
        let pane = try pane("cat old\r\n" + String(repeating: "x\r\n", count: 30) + "cat new")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane) && pane.find.select(next: false))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: 1) })
        #expect(try pane.capture().lines[0].highlights.first == SearchHighlight(columns: 0...2, selected: true))
        pane.writeOutput("\r\ncat newer\r\n\r\n\r\n\r\n")
        let frame = try pane.capture()
        #expect(frame.text.first == "cat old")
        #expect(frame.lines[0].highlights.first == SearchHighlight(columns: 0...2, selected: true))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 3, selected: 2) })
    }

    /// Rows can fill a page and leave the screen between 2 frames.
    @Test func matchesThatArriveBetweenTwoFramesHaveMarks() throws {
        let pane = try pane("start\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 0 })
        _ = try marks(pane)
        pane.writeOutput(String(repeating: "cat\r\n", count: 30) + String(repeating: "x\r\n", count: 3000))
        try pane.scroll(by: -4000)
        let frame = try pane.capture()
        #expect(frame.text == ["start", "cat", "cat", "cat", "cat"])
        #expect(frame.lines.map { $0.highlights.map(\.columns) } == [[], [0...2], [0...2], [0...2], [0...2]])
    }

    @Test func trimmingTheScrollbackRemovesTheMarksOfDiscardedRows() throws {
        let pane = try pane("cat\r\n" + String(repeating: "x\r\n", count: 6000))
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        try pane.scrollToTop()
        #expect(try marks(pane) == [0: [SearchHighlight(columns: 0...2, selected: false)]])
        try pane.core.applyScrollback(ScrollbackLimits(maxBytes: 1_000_000, maxLines: 4))
        let frame = try pane.capture()
        #expect(!frame.text.contains("cat"))
        #expect(frame.lines.allSatisfy { $0.highlights.isEmpty })
    }

    @Test func stillFramesKeepOnlyTheCurrentSearchMarks() throws {
        let pane = try pane("cat dog\r\ncat")
        defer { pane.close() }
        let bar = Bar()
        let plain = SearchHighlight(columns: 0...2, selected: false)
        let selected = SearchHighlight(columns: 0...2, selected: true)
        #expect(bar.find("cat", in: pane))
        #expect(try marks(pane) == [0: [plain], 1: [plain]])
        #expect(waitUntil(5) { bar.last?.total == 2 })
        #expect(try marks(pane) == [0: [plain], 1: [plain]])
        #expect(pane.find.select(next: true))
        #expect(waitUntil(5) { bar.last?.selected == 0 })
        #expect(try marks(pane) == [0: [plain], 1: [selected, plain]])
        #expect(try marks(pane) == [0: [plain], 1: [selected, plain]])
        #expect(bar.find("dog", in: pane))
        #expect(try marks(pane) == [0: [SearchHighlight(columns: 4...6, selected: false)]])
        #expect(bar.find("", in: pane))
        #expect(try marks(pane).isEmpty)
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 2, selected: nil) && pane.find.isAtRest })
        #expect(try marks(pane) == [0: [plain], 1: [plain]])
        pane.writeOutput("\u{1b}[Hdog")
        #expect(try marks(pane) == [1: [plain]])
        pane.reset()
        #expect(try marks(pane).isEmpty)
    }

    /// A frame holds the terminal, and with it every key that the person types.
    @Test(arguments: [3000, 1500]) func aFrameDoesNotPayForTheMatchesOutsideIt(tail: Int) throws {
        let empty = try pane("", rows: 24)
        defer { empty.close() }
        let pane = try pane("", rows: 24)
        defer { pane.close() }
        let block = String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000)
        for target in [empty, pane] {
            try target.core.applyScrollback(ScrollbackLimits(maxBytes: 40_000_000, maxLines: nil))
            for _ in 0..<60 { target.writeOutput(block) }
            target.writeOutput(String(repeating: "b\r\n", count: tail))
        }
        let bar = Bar(), control = Bar()
        #expect(control.find("zz", in: empty))
        #expect(waitUntil(20) { control.last?.total == 0 })
        #expect(bar.find("a", in: pane))
        #expect(try rests(empty) && empty.find.progress.total == 0)
        #expect(try rests(pane) && pane.find.progress.total == nil)
        // Timing the scans separately puts an idle wait between the two sets of captures.
        _ = try empty.capture()
        _ = try pane.capture()
        var baseline = [Duration](), matched = [Duration]()
        for _ in 0..<5 {
            baseline.append(try ContinuousClock().measure { _ = try empty.capture() })
            matched.append(try ContinuousClock().measure { _ = try pane.capture() })
        }
        let without = try #require(baseline.min()), with = try #require(matched.min())
        #expect(try marks(empty).isEmpty)
        #expect(try marks(pane).isEmpty)
        try pane.scrollToTop()
        #expect(try marks(pane).values.map(\.count) == Array(repeating: 19, count: 24))
        print("FRAMES without \(without) with \(with)")
        #expect(with < without * 3)
    }

    /// The library checks every match that it holds in each feed of a finished scan, against every page
    /// (src/terminal/search/screen.zig pruneHistory), so the scan stops while that check is still short.
    @Test func aScanOfTooManyMatchesStopsWithoutATotal() throws {
        let pane = try pane("", rows: 24, limit: 10_000)
        defer { pane.close() }
        for _ in 0..<12 { pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000)) }
        #expect(try pane.scrollbackRows() > 11_000)
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(try rests(pane) && pane.find.progress.total == nil)
        #expect(try marks(pane).count == 23)
        // Both directions still work on the newest matches.
        #expect(pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last == SearchProgress(total: nil, selected: 0) })
        #expect(pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected ?? 0 > 0 })
        let oldest = try #require(bar.last?.selected)
        // The last page can add as many matches as it has cells.
        #expect(oldest >= 10_000 && oldest < 60_000)
    }

    /// The library scans both screens but tells only the count of the one in use.
    @Test func theOtherScreenDoesNotHideAFullScan() throws {
        let pane = try pane("", rows: 24, limit: 10_000)
        defer { pane.close() }
        for _ in 0..<12 { pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000)) }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(try rests(pane) && pane.find.progress.total == nil)
        usleep(400_000)
        let before = pane.core.perform { _ in pane.find.feeds }
        pane.writeOutput("\u{1b}[?1049h\u{1b}[Hcat")
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 1, selected: nil) })
        usleep(400_000)
        // One look at the new screen, and no more of the scan that stopped.
        #expect(pane.core.perform { _ in pane.find.feeds } == before + 1)
        pane.writeOutput("\u{1b}[?1049l")
        #expect(waitUntil(5) { bar.last?.total == nil })
        #expect(pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected ?? 0 > 0 })
        #expect(try #require(bar.last?.selected) < 70_000)
    }

    @Test func aSearchThatStartsOnTheOtherScreenFindsBoth() throws {
        let pane = try pane(String(repeating: "cat\r\n", count: 3000) + "\u{1b}[?1049h\u{1b}[Hcat cat")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 2 })
        pane.writeOutput("\u{1b}[?1049l")
        #expect(waitUntil(5) { bar.last?.total == 3000 })
    }

    @Test func aTotalUpToTheLimitIsExact() throws {
        for (rows, total) in [(10_000, 10_000), (10_001, nil)] {
            let pane = try pane("", rows: 24, limit: 10_000)
            defer { pane.close() }
            // The plain rows are older, so the scan does not end on the page of the last match.
            pane.writeOutput(String(repeating: "x\r\n", count: 3000) + String(repeating: "cat\r\n", count: rows))
            let bar = Bar()
            #expect(bar.find("cat", in: pane) && pane.find.select(next: true))
            #expect(waitUntil(10) { bar.last == SearchProgress(total: total, selected: 0) }, "\(rows): \(String(describing: bar.last))")
        }
    }

    private func logPane(_ lines: Int) throws -> Pane {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 80, rows: 24)
        pane.writeOutput((0..<lines).map { "\($0) ".padding(toLength: 6, withPad: " ", startingAt: 0) + "e e e e e e e e\r\n" }.joined())
        return pane
    }

    /// The engine counts every match. A check of all matches costs their number times the number of pages
    /// (src/terminal/search/screen.zig pruneHistory), so few pages are no reason to stop.
    @Test(arguments: [1260, 1500, 1800, 1900, 6000]) func aCommonLetterHasATotalInAShortScrollback(lines: Int) throws {
        let pane = try logPane(lines)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("e", in: pane))
        #expect(waitUntil(20) { bar.last?.total == lines * 8 }, "\(String(describing: bar.last))")
        #expect(try rests(pane) && pane.find.progress.total == lines * 8)
    }

    /// The same matches with and without 200 MB of older rows.
    @Test func manyPagesLowerTheLimit() throws {
        for (older, total) in [(0, 20_000), (300_000, nil)] {
            let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 80, rows: 24)
            defer { pane.close() }
            try pane.core.applyScrollback(ScrollbackLimits(maxBytes: 200_000_000, maxLines: nil))
            for _ in 0..<(older / 1000) { pane.writeOutput(String(repeating: "x\r\n", count: 1000)) }
            for _ in 0..<20 { pane.writeOutput(String(repeating: "cat\r\n", count: 1000)) }
            let bar = Bar()
            #expect(bar.find("cat", in: pane))
            #expect(try rests(pane) && pane.find.progress.total == total, "\(older): \(pane.find.progress)")
        }
    }

    /// The library keeps every match in memory, so a scan counts at most 50,000.
    @Test func fewPagesDoNotHoldMatchesWithoutEnd() throws {
        for (rows, total) in [(50_000, 50_000), (50_001, nil)] {
            let pane = try pane("", rows: 24)
            defer { pane.close() }
            // The plain rows are older, so the scan does not end on the page of the last match.
            pane.writeOutput(String(repeating: "x\r\n", count: 3000) + String(repeating: "cat\r\n", count: rows))
            let bar = Bar()
            #expect(bar.find("cat", in: pane))
            #expect(try rests(pane) && pane.find.progress.total == total, "\(rows): \(pane.find.progress)")
        }
    }

    /// Output takes a finished scan over the same number.
    @Test func outputEndsAFinishedScanAtTheSameNumber() throws {
        let pane = try pane(String(repeating: "x\r\n", count: 3000) + "cat\r\n", rows: 24)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        for _ in 0..<49 { pane.writeOutput(String(repeating: "cat\r\n", count: 1000)) }
        #expect(waitUntil(20) { bar.last?.total == 49_001 })
        pane.writeOutput(String(repeating: "cat\r\n", count: 1000))
        #expect(waitUntil(20) { bar.last?.total == nil })
        #expect(try rests(pane) && pane.find.progress.total == nil)
    }

    /// Output without a match makes each check of the matches longer too.
    @Test func newPagesEndAScanThatWouldCheckTooMuch() throws {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 80, rows: 24)
        defer { pane.close() }
        try pane.core.applyScrollback(ScrollbackLimits(maxBytes: 200_000_000, maxLines: nil))
        pane.writeOutput(String(repeating: String(repeating: "e ", count: 30) + "\r\n", count: 1500))
        let bar = Bar()
        #expect(bar.find("e", in: pane) && pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last == SearchProgress(total: 45_000, selected: 0) })
        for _ in 0..<200 { pane.writeOutput(String(repeating: "x\r\n", count: 1000)) }
        #expect(waitUntil(20) { bar.last?.total == nil })
        #expect(try rests(pane) && pane.find.progress.total == nil)
        // The step from the newest `e` still finds its neighbor in the same row.
        #expect(pane.find.select(next: true))
        #expect(try waitUntil(20) { try marks(pane).values.joined().contains { $0.selected && $0.columns == 56...56 } })
    }

    /// Output that adds more than 10,000 matches, and a step from the middle of the scrollback after it.
    @Test func aCommonLetterKeepsItsChosenMatchOverOutput() throws {
        let pane = try logPane(500)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("e", in: pane))
        for _ in 0..<200 { #expect(pane.find.select(next: true)) }
        #expect(waitUntil(10) { bar.last == SearchProgress(total: 4000, selected: 199) })
        for _ in 0..<15 {
            pane.writeOutput(String(repeating: "e e e e e e e e\r\n", count: 100))
            usleep(50_000)
        }
        #expect(waitUntil(10) { bar.last == SearchProgress(total: 16_000, selected: 12_199) }, "\(String(describing: bar.last))")
        #expect(pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last?.selected == 12_200 })
        #expect(pane.find.select(next: false) && pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected == 12_198 })
    }

    /// The scan starts again while a step and a new text wait. The step is for the old text.
    @Test(arguments: [true, false]) func aStepDoesNotChooseAMatchOfTheNextText(next: Bool) throws {
        let pane = try pane("cat\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        #expect(try rests(pane))
        pane.core.perform { _ in
            // More than any limit lets a finished scan gain. The scan waits for the terminal while the person types.
            for _ in 0..<60 { pane.writeOutput(String(repeating: "cat cat cat cat dog\r\n", count: 1000)) }
            #expect(waitUntil(10) { pane.find.isScanning })
            #expect(pane.find.select(next: next))
            #expect(bar.find("dog", in: pane))
        }
        #expect(try rests(pane))
        #expect(pane.find.progress.selected == nil)
        #expect(try !marks(pane).values.joined().contains(where: \.selected))
    }

    /// The scan passes its limit on the last page that it reads, so it has seen every match.
    @Test func aScanThatEndsOnThePageOfTheLimitHasATotal() throws {
        let pane = try pane("", rows: 24, limit: 10_000)
        defer { pane.close() }
        pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 600))
        for _ in 0..<4 { pane.writeOutput(String(repeating: "b\r\n", count: 1000)) }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(10) { bar.last?.total == 11_400 }, "\(String(describing: bar.last))")
    }

    /// The text of the row with the chosen match.
    private func chosen(_ pane: Pane) throws -> String? {
        let frame = try pane.capture()
        return frame.lines.indices.first { frame.lines[$0].highlights.contains(where: \.selected) }.map { frame.text[$0] }
    }

    private func step(_ pane: Pane, older: Bool, to row: String) throws {
        #expect(pane.find.select(next: older))
        let arrived = try waitUntil(10) { try chosen(pane) == row }, now = try chosen(pane)
        try #require(arrived, "\(row): \(String(describing: now))")
    }

    /// 25,000 matches of new output, so older pages are left when the new scan stops.
    private func flood(_ pane: Pane) throws {
        for _ in 0..<25 {
            pane.writeOutput(String(repeating: "new cat\r\n", count: 1000))
            usleep(20_000)
        }
        #expect(try rests(pane) && pane.find.progress.total == nil)
    }

    /// The engine keeps every match, so output moves neither the chosen one nor the steps from it
    /// (src/terminal/search/screen.zig reloadActive, selectNext and selectPrev).
    @Test func outputAboveTheLimitKeepsTheChosenMatch() throws {
        let rows = (0..<10).map { "cat \($0)" } + (0..<3000).map { _ in "x" } + (10..<40).map { "cat \($0)" }
        let pane = try pane(rows.joined(separator: "\r\n") + "\r\n", limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        for row in (28..<40).reversed() { try step(pane, older: true, to: "cat \(row)") }
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 40, selected: 11) })
        let before = try pane.capture().text
        try flood(pane)
        #expect(try pane.capture().text == before)
        #expect(try chosen(pane) == "cat 28")
        #expect(try marks(pane).values.joined().filter(\.selected).count == 1)
        try flood(pane)
        #expect(try chosen(pane) == "cat 28")
        // The steps go on from there, also over pages without a match, and wrap only at the oldest match.
        for row in (0..<28).reversed() { try step(pane, older: true, to: "cat \(row)") }
        for row in 1..<40 { try step(pane, older: false, to: "cat \(row)") }
        try step(pane, older: false, to: "new cat")
        for row in (0..<40).reversed() { try step(pane, older: true, to: "cat \(row)") }
        try step(pane, older: true, to: "new cat")
        #expect(waitUntil(5) { bar.last?.selected == 0 })
    }

    @Test func aTotalDoesNotFallWhileTheScanStartsAgain() throws {
        let pane = try pane("cat\r\n", limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        try flood(pane)
        let totals = bar.shown.withLock { $0.compactMap(\.total) }
        #expect(totals == totals.sorted())
    }

    /// The scan stops before it has every match, but the person's step to an older one must find it.
    @Test func aStepGoesOnPastTheOldestMatchOfTheScan() throws {
        let pane = try pane("", rows: 24, limit: 10_000)
        defer { pane.close() }
        pane.writeOutput((0..<20_000).map { "cat \($0)" }.joined(separator: "\r\n"))
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(try rests(pane) && pane.find.select(next: false))
        #expect(waitUntil(10) { pane.find.progress.selected != nil })
        let last = try #require(pane.find.progress.selected)
        #expect(last >= 10_000 && last < 19_990)
        #expect(try chosen(pane) == "cat \(19_999 - last)")
        try step(pane, older: true, to: "cat \(19_998 - last)")
        try step(pane, older: true, to: "cat \(19_997 - last)")
        try step(pane, older: false, to: "cat \(19_998 - last)")
        // Back on a match of the scan, the number is known again.
        try step(pane, older: false, to: "cat \(19_999 - last)")
        #expect(waitUntil(5) { pane.find.progress.selected == last })
        try step(pane, older: false, to: "cat \(20_000 - last)")
        #expect(waitUntil(5) { pane.find.progress.selected == last - 1 })
    }

    /// The scrollback drops its oldest rows, and the chosen match can be on one of them.
    @Test(arguments: [true, false]) func aStepAfterTheChosenMatchIsGoneFindsAnotherOne(older: Bool) throws {
        let pane = try pane((0..<40).map { "cat \($0)" }.joined(separator: "\r\n") + "\r\n", limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        for row in (30..<40).reversed() { try step(pane, older: true, to: "cat \(row)") }
        try flood(pane)
        #expect(try chosen(pane) == "cat 30")
        pane.writeOutput("\u{1b}[3J")
        #expect(pane.find.select(next: older))
        #expect(try waitUntil(10) { try chosen(pane) == "new cat" })
        let frame = try pane.capture()
        let row = frame.lines.indices.first { frame.lines[$0].highlights.contains(where: \.selected) }
        // The rows in view are what is left: next wraps to the newest match, and previous starts at the oldest.
        #expect(row == (older ? 3 : 0))
    }

    /// src/terminal/search/screen.zig resetIfDimensionsChanged starts a new search, and that one has no choice.
    @Test func aResizeForgetsTheChosenMatchButAnotherCaseKeepsIt() throws {
        let pane = try pane((0..<40).map { "cat \($0)" }.joined(separator: "\r\n") + "\r\n", limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        for row in (30..<40).reversed() { try step(pane, older: true, to: "cat \(row)") }
        try flood(pane)
        #expect(bar.find("CAT", in: pane))
        try step(pane, older: true, to: "cat 29")
        #expect(bar.find("ca", in: pane) && pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last?.selected == 0 })
        #expect(try chosen(pane) == "new cat")
        #expect(pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last?.selected == 1 })
        var size = pane.geometry
        size.cols = 12
        try pane.fitDisplay(size)
        #expect(try chosen(pane) == nil)
        #expect(pane.find.select(next: true))
        #expect(waitUntil(10) { bar.last?.selected == 0 })
    }

    @Test func aStepCrossesPagesWithoutAMatchInAFinishedScan() throws {
        let pane = try pane("cat old\r\n" + String(repeating: "x\r\n", count: 20_000) + "cat mid\r\n"
            + String(repeating: "x\r\n", count: 20_000) + "cat new\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(10) { bar.last?.total == 3 })
        for row in ["cat new", "cat mid", "cat old", "cat new"] { try step(pane, older: true, to: row) }
        for row in ["cat old", "cat mid", "cat new", "cat old"] { try step(pane, older: false, to: row) }
        #expect(waitUntil(5) { bar.last == SearchProgress(total: 3, selected: 2) })
    }

    /// A new search of the view reads the newest page twice, so only a new page needs one.
    @Test func framesShareTheSearchOfTheView() throws {
        let pane = try pane("cat\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        for _ in 0..<50 {
            pane.writeOutput("cat\r\n")
            #expect(try marks(pane).count == 4 || pane.scrollbackRows() == 0)
        }
        #expect(pane.core.perform { _ in pane.find.viewSearches } == 1)
    }

    /// What a frame marks depends on its rows alone, whatever came before it.
    @Test func eachFrameMarksExactlyTheMatchesInItsRows() throws {
        let pane = try pane("", rows: 6)
        defer { pane.close() }
        try pane.core.applyScrollback(ScrollbackLimits(maxBytes: 1_000_000, maxLines: nil))
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        var seed: UInt64 = 42
        func random(_ below: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int(seed >> 33) % below
        }
        var marked = 0
        for round in 0..<3000 {
            // Several changes between two frames, as in a fast program. Few of them replace the pages.
            for _ in 0...random(3) {
                switch random(60) {
                case 0..<20: pane.writeOutput((0..<random(12)).map { _ in ["cat", "x cat", "dog", ""][random(4)] + "\r\n" }.joined())
                case 20..<30: pane.writeOutput((0..<random(600)).map { _ in ["cat\r\n", "x\r\n"][random(2)] }.joined())
                case 30..<45: try pane.scroll(by: random(400) - 200)
                case 45..<52: try pane.scroll(by: random(3000) - 1500)
                case 52..<57: pane.writeOutput("\u{1b}[\(1 + random(6));1Hcat")
                case 57, 58: pane.writeOutput(["\u{1b}[?1049h", "\u{1b}[?1049l", "\u{1b}[?1049l", "\u{1b}[3J", "\u{1b}[2J"][random(5)])
                default:
                    var size = pane.geometry
                    (size.cols, size.rows) = (UInt16(8 + random(20)), UInt16(3 + random(6)))
                    try pane.fitDisplay(size)
                }
            }
            let frame = try pane.capture()
            let wanted = frame.text.map { row in
                row.ranges(of: "cat").map { row.distance(from: row.startIndex, to: $0.lowerBound) }
            }
            let shown = frame.lines.map { Set($0.highlights.map(\.columns.lowerBound)).sorted() }
            marked += shown.joined().count
            try #require(shown == wanted, "round \(round): \(frame.text)")
        }
        #expect(marked > 200)
    }

    /// Output adds matches to a finished scan too, so the scan starts again when it holds too many.
    @Test func aFinishedScanDoesNotCollectMatchesWithoutEnd() throws {
        let pane = try pane("cat\r\n", rows: 24, limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        for _ in 0..<12 {
            pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000))
            usleep(150_000)
        }
        #expect(waitUntil(10) { bar.last?.total == nil })
        #expect(try rests(pane) && pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected ?? 0 > 0 })
        #expect(try #require(bar.last?.selected) < 70_000)
    }

    /// The scan starts again when it sees this output, and the person's step comes at the same moment.
    @Test(arguments: [true, false]) func aStepIsNotLostWhenTheScanStartsAgain(next: Bool) throws {
        let pane = try pane("cat\r\n", rows: 24, limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000))
        #expect(pane.find.select(next: next))
        #expect(try rests(pane))
        let chosen = try #require(pane.find.progress.selected)
        #expect(next ? chosen == 0 : chosen > 0)
        #expect(try marks(pane).values.joined().contains(where: \.selected))
    }

    /// The step comes when the new scan has read only its first page. Where it goes must not depend on that moment.
    @Test func previousWrapsToTheSameMatchBeforeTheScanRests() throws {
        let pane = try pane("cat\r\n", rows: 24, limit: 10_000)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        #expect(try rests(pane))
        pane.core.perform { _ in
            for _ in 0..<12 { pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000)) }
            #expect(waitUntil(10) { pane.find.isScanning })
            #expect(pane.find.select(next: false))
        }
        #expect(try rests(pane))
        let early = try #require(pane.find.progress.selected)
        #expect(early >= 10_000)
        #expect(pane.find.select(next: true) && pane.find.select(next: true))
        #expect(pane.find.select(next: false) && pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected == early })
    }

    /// src/terminal/search/Thread.zig startTimer: the engine reads the terminal again whether or not it draws.
    @Test func aPaneThatDrawsNoFrameStillCounts() throws {
        let pane = try pane("cat\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        pane.writeOutput("cat\r\n")
        #expect(waitUntil(5) { bar.last?.total == 2 })
    }

    @Test func aFrameWithoutAChangeDoesNotReadTheScrollbackAgain() throws {
        let pane = try pane("cat\r\n")
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        _ = try pane.capture()
        #expect(try rests(pane))
        let before = pane.core.perform { _ in pane.find.feeds }
        #expect(before > 0)
        for _ in 0..<20 {
            _ = try pane.capture()
            usleep(20_000)
        }
        usleep(400_000)
        #expect(pane.core.perform { _ in pane.find.feeds } == before)
        // A change of the rows without output counts.
        var size = pane.geometry
        size.cols = 2
        try pane.fitDisplay(size)
        _ = try pane.capture()
        #expect(waitUntil(5) { pane.core.perform { _ in pane.find.feeds } > before })
    }

    /// src/terminal/search/terminal.zig select: a match in view does not move the rows.
    @Test func aMatchInViewDoesNotScroll() throws {
        let pane = try pane(String(repeating: "x\r\n", count: 30) + "cat\r\nend")
        defer { pane.close() }
        try pane.scroll(by: -1)
        let before = try pane.capture().text
        let bar = Bar()
        #expect(before.contains("cat") && bar.find("cat", in: pane) && pane.find.select(next: true))
        #expect(waitUntil(5) { bar.last?.selected == 0 })
        #expect(try pane.capture().text == before)
    }

    @Test func anEmptyNeedleEndsTheSearch() throws {
        let pane = try pane("cat")
        defer { pane.close() }
        let bar = Bar()
        #expect(!bar.find("", in: pane))
        #expect(bar.find("cat", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        #expect(bar.find("", in: pane))
        #expect(waitUntil(5) { bar.last == SearchProgress() })
        #expect(try marks(pane).isEmpty)
        #expect(!pane.find.select(next: true))
    }

    // Config.zig: search-background #FFE082, search-selected-background #F2A57E, both with black text.
    @Test func matchesUseTheSearchColorsUnderTheSelection() throws {
        for f in try InkFixture.cases() {
            let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
            let plain = try screen.readback("\u{1b}[?25l\u{1b}[31mcat cat cat")
            var frame = try screen.pipeline.capture()
            frame.lines[0].highlights = [SearchHighlight(columns: 4...6, selected: true),
                                         SearchHighlight(columns: 0...2, selected: false),
                                         SearchHighlight(columns: 4...6, selected: false)]
            frame.lines[0].selection = 2...4
            let image = try screen.readback(frame)
            #expect(screen.previous?.layout.rows == [0])
            func paint(_ code: String) -> String { "\u{1b}[\(code)m" }
            let match = paint("0;38;2;0;0;0;48;2;255;224;130"), chosen = paint("0;38;2;0;0;0;48;2;242;165;126")
            let selection = paint("0;38;2;0;0;0;48;2;255;255;255")
            let wanted = try PhysicalDoubleUnderlineTests.Screen(f.font).readback(
                "\u{1b}[?25l" + match + "ca" + selection + "t c" + chosen + "at" + paint("0;31") + " cat")
            #expect(image.rgba.elementsEqual(wanted.rgba), "\(f.points) points, scale \(f.scale)")
            #expect(try screen.readback("").rgba.elementsEqual(plain.rgba))
        }
    }
}

@MainActor
struct HostSearchTests {
    @Test func theAppLearnsTheTotalTheChosenMatchAndTheEnd() async throws {
        let host = try HostFixture("printf 'cat cat READY'; exec /bin/sleep 60")
        defer { host.pane.close() }
        #expect(!host.pane.search(""))
        host.pane.start()
        #expect(await host.until { host.pane.text(visibleOnly: false).contains("READY") })
        #expect(host.pane.search("cat"))
        #expect(await host.until { host.recorder.events.contains(.searchTotal(2)) })
        #expect(host.pane.selectMatch(next: true))
        #expect(await host.until { host.recorder.events.contains(.searchSelected(0)) })
        #expect(host.pane.search(""))
        #expect(await host.until { host.recorder.events.suffix(2) == [.searchTotal(nil), .searchSelected(nil)] })
        #expect(!host.pane.selectMatch(next: true))
    }

    private let cat = "\u{1B}[H\u{1B}[2Jcat 1\r\ncat 2\r\ncat 3"

    private func totals(_ host: HostFixture) -> [Int?] {
        host.recorder.events.compactMap { if case .searchTotal(let total) = $0 { .some(total) } else { nil } }
    }

    private func selected(_ host: HostFixture) -> Int? {
        host.recorder.events.lazy.reversed().compactMap { event -> Int?? in
            if case .searchSelected(let index) = event { .some(index) } else { nil }
        }.first ?? nil
    }

    /// src/Surface.zig performBindingAction: what each action answers, and what the app hears.
    @Test func eachSearchActionAnswersAsTheEngine() async throws {
        let (host, pane) = try HostFixture.quiet(cat)
        defer { host.pane.close() }
        func perform(_ action: String) -> Bool { host.pane.perform(action: action) }
        #expect(!perform("search:") && !perform("navigate_search:next") && !perform("navigate_search:previous"))
        #expect(!host.recorder.events.contains(.searchEnded))
        #expect(!perform("end_search"))
        // The app hears of the end all the same, so that a stale search field goes away.
        #expect(host.recorder.events.contains(.searchEnded))
        #expect(!perform("search_selection"))
        #expect(perform("start_search") && host.recorder.events.contains(.searchStarted(needle: "")))
        // Only the first text starts a search.
        #expect(!perform("navigate_search:next") && totals(host).isEmpty)

        try pane.core.perform { _ in
            try pane.core.setSelection(GhosttySelection(start: pane.core.gridRef(x: 0, y: 1),
                                                        end: pane.core.gridRef(x: 4, y: 1), rectangle: false))
        }
        #expect(perform("search_selection") && host.recorder.events.contains(.searchStarted(needle: "cat 2")))
        #expect(perform("search:cat") && perform("navigate_search:next") && perform("navigate_search:previous"))
        #expect(await host.until { totals(host).last == 3 && selected(host) == 2 })
        #expect(perform("search:"))
        #expect(await host.until { host.recorder.events.suffix(2) == [.searchTotal(nil), .searchSelected(nil)] })
        #expect(!perform("search:") && !perform("navigate_search:next"))
        #expect(perform("search:cat"))
        #expect(await host.until { totals(host).last == 3 })
        #expect(perform("end_search") && !perform("end_search"))
        #expect(await host.until { host.recorder.events.suffix(2) == [.searchTotal(nil), .searchSelected(nil)] })
    }

    /// src/terminal/search/screen.zig selectNext and selectPrev: 0 is the newest match, and both ends wrap.
    @Test(arguments: [("next", [0, 1, 2, 0]), ("previous", [2, 1, 0, 2])])
    func bothDirectionsWrapAtTheLastMatch(_ direction: String, _ order: [Int]) async throws {
        let (host, _) = try HostFixture.quiet(cat)
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "search:cat"))
        #expect(await host.until { totals(host).last == 3 })
        #expect(selected(host) == nil)
        for index in order {
            #expect(host.pane.perform(action: "navigate_search:" + direction))
            #expect(await host.until { selected(host) == index }, "\(index)")
        }
    }

    /// src/terminal/search/Thread.zig changeNeedle: the same text in other letters keeps the chosen match.
    @Test func onlyAnotherTextForgetsTheChosenMatch() async throws {
        let (host, _) = try HostFixture.quiet(cat)
        defer { host.pane.close() }
        #expect(host.pane.perform(action: "search:cat") && host.pane.perform(action: "navigate_search:next"))
        #expect(await host.until { selected(host) == 0 })
        #expect(host.pane.perform(action: "search:CAT") && host.pane.perform(action: "navigate_search:next"))
        #expect(await host.until { selected(host) == 1 })
        #expect(host.pane.perform(action: "search:cat 3"))
        #expect(await host.until { totals(host).last == 1 && selected(host) == nil })
    }

    /// Thousands of steps of a long scan must not queue behind a busy main thread.
    @Test func aBusyAppHearsOnlyTheNewestCount() async throws {
        let (host, pane) = try HostFixture.quiet("")
        defer { host.pane.close() }
        for _ in 0..<10 { pane.writeOutput(String(repeating: "cat\r\n", count: 1000)) }
        let kept = try pane.scrollbackRows() + 1
        #expect(host.pane.perform(action: "search:cat"))
        let end = ContinuousClock.now + .seconds(20)
        while pane.find.progress.total.map({ $0 < 10_000 }) ?? true {
            try #require(ContinuousClock.now < end, "\(pane.find.progress) of \(kept) rows")
            usleep(2000)
        }
        #expect(totals(host).isEmpty)
        #expect(await host.until { totals(host).last == 10_000 })
        #expect(totals(host).count == 1)
    }
}
