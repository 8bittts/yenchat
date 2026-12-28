import Foundation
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
}
