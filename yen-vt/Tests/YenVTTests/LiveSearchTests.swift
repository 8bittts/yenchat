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

    private func pane(_ output: String, rows: UInt16 = 5) throws -> Pane {
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 20, rows: rows)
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
            return before > 0 && pane.core.perform { _ in pane.find.feeds } == before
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

    /// A frame holds the terminal, and with it every key that the person types.
    @Test func aFrameDoesNotPayForTheMatchesOutsideIt() throws {
        let pane = try pane("", rows: 24)
        defer { pane.close() }
        try pane.core.applyScrollback(ScrollbackLimits(maxBytes: 40_000_000, maxLines: nil))
        for _ in 0..<60 { pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000)) }
        pane.writeOutput(String(repeating: "b\r\n", count: 3000))
        func frames() throws -> Duration {
            _ = try pane.capture()
            return try (0..<5).map { _ in try ContinuousClock().measure { _ = try pane.capture() } }.min()!
        }
        let bar = Bar()
        #expect(bar.find("zz", in: pane))
        #expect(waitUntil(20) { bar.last?.total == 0 })
        let without = try frames()
        #expect(bar.find("a", in: pane))
        #expect(try rests(pane) && pane.find.progress.total == nil)
        let with = try frames()
        print("FRAMES without \(without) with \(with)")
        #expect(with < without * 3)
    }

    /// The library checks every match that it holds in each feed of a finished scan, against every page
    /// (src/terminal/search/screen.zig pruneHistory), so the scan stops while that check is still short.
    @Test func aScanOfTooManyMatchesStopsWithoutATotal() throws {
        let pane = try pane("", rows: 24)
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
        let pane = try pane("", rows: 24)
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
            let pane = try pane("", rows: 24)
            defer { pane.close() }
            // The plain rows are older, so the scan does not end on the page of the last match.
            pane.writeOutput(String(repeating: "x\r\n", count: 3000) + String(repeating: "cat\r\n", count: rows))
            let bar = Bar()
            #expect(bar.find("cat", in: pane) && pane.find.select(next: true))
            #expect(waitUntil(10) { bar.last == SearchProgress(total: total, selected: 0) }, "\(rows): \(String(describing: bar.last))")
        }
    }

    /// Output adds matches to a finished scan too, so the scan starts again when it holds too many.
    @Test func aFinishedScanDoesNotCollectMatchesWithoutEnd() throws {
        let pane = try pane("cat\r\n", rows: 24)
        defer { pane.close() }
        let bar = Bar()
        #expect(bar.find("a", in: pane))
        #expect(waitUntil(5) { bar.last?.total == 1 })
        for _ in 0..<12 {
            pane.writeOutput(String(repeating: String(repeating: "a", count: 19) + "\r\n", count: 1000))
            usleep(150_000)
        }
        #expect(waitUntil(10) { bar.last?.total == nil })
        #expect(pane.find.select(next: false))
        #expect(waitUntil(10) { bar.last?.selected ?? 0 > 0 })
        #expect(try #require(bar.last?.selected) < 70_000)
    }

    /// The scan starts again when it sees this output, and the person's step comes at the same moment.
    @Test(arguments: [true, false]) func aStepIsNotLostWhenTheScanStartsAgain(next: Bool) throws {
        let pane = try pane("cat\r\n", rows: 24)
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
        usleep(400_000)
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
