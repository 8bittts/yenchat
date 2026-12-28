import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Expected places follow src/Surface.zig dumpTextLocked. The baseline of this face is 8 of 34 pixels
/// above the cell's bottom, so a first-row origin is 2 + (34 - 8) / 2 = 15 points down.
@MainActor
struct HostSelectionTests {
    typealias Cell = (x: UInt16, y: UInt32)

    private func select(_ host: HostFixture, _ start: Cell, _ end: Cell, rectangle: Bool = false) throws {
        let core = try #require(host.pane.pane).core
        try core.perform { _ in
            var range = GhosttySelection()
            range.start = try core.gridRef(x: start.x, y: start.y, tag: GHOSTTY_POINT_TAG_SCREEN)
            range.end = try core.gridRef(x: end.x, y: end.y, tag: GHOSTTY_POINT_TAG_SCREEN)
            range.rectangle = rectangle
            try core.setSelection(range)
        }
    }

    @Test func noSelectionIsNil() async throws {
        let host = try await HostFixture.showing("hello")
        defer { host.pane.close() }
        #expect(host.pane.selection == nil)
    }

    @Test func aRangeReadsTheSameInBothDirections() async throws {
        let host = try await HostFixture.showing("hello  \r\nworld")
        defer { host.pane.close() }
        // The engine subtracts the ends, so the last cell is not counted.
        let wanted = HostSelection(text: "ello  \nwor", offset: 1, length: 11, origin: CGPoint(x: 10, y: 15))
        try select(host, (1, 0), (2, 1))
        #expect(host.pane.selection == wanted)
        try select(host, (2, 1), (1, 0))
        #expect(host.pane.selection == wanted)
    }

    @Test func aRectangleStartsAtItsTopLeft() async throws {
        let host = try await HostFixture.showing("abcdef\r\nghijkl")
        defer { host.pane.close() }
        try select(host, (4, 0), (1, 1), rectangle: true)
        #expect(host.pane.selection
            == HostSelection(text: "bcde\nhijk", offset: 1, length: 13, origin: CGPoint(x: 10, y: 15)))
    }

    /// macOS reads the selected range in the text of `text(visibleOnly: false)`, in UTF-16 units.
    @Test func theTextRangeCountsUTF16UnitsOfTheWholeText() async throws {
        let host = try await HostFixture.showing("a😀🇯🇵e\u{301}x\r\nab  \r\n\r\nlast")
        defer { host.pane.close() }
        #expect(host.pane.selectedTextRange == nil)
        let text = host.pane.text(visibleOnly: false) as NSString
        let cases: [(start: Cell, end: Cell, wanted: NSRange)] = [
            ((0, 0), (0, 0), NSRange(location: 0, length: 1)),
            ((1, 0), (4, 0), NSRange(location: 1, length: 6)),
            ((5, 0), (6, 0), NSRange(location: 7, length: 3)),
            ((6, 0), (1, 1), NSRange(location: 9, length: 4)),
            ((0, 3), (3, 3), text.range(of: "last")),
        ]
        for (start, end, wanted) in cases {
            for (from, to) in [(start, end), (end, start)] {
                try select(host, from, to)
                let range = try #require(host.pane.selectedTextRange)
                #expect(range == wanted, "\(from) \(to)")
                #expect(text.substring(with: range) == host.pane.selection?.text)
            }
        }
        try select(host, (6, 0), (0, 1), rectangle: true)
        #expect(host.pane.selectedTextRange == NSRange(location: 0, length: 15))
    }

    /// A blank cell has no unit in the text, so a range there is empty or ends with its row.
    @Test func aRangeInBlankCellsStaysInsideTheText() async throws {
        let host = try await HostFixture.showing("ab\r\n\r\ncd")
        defer { host.pane.close() }
        let length = (host.pane.text(visibleOnly: false) as NSString).length
        for (start, end) in [((4, 0), (6, 0)), ((4, 0), (1, 2)), ((3, 1), (5, 1)), ((5, 2), (7, 2))] as [(Cell, Cell)] {
            try select(host, start, end)
            let range = try #require(host.pane.selectedTextRange)
            #expect(range.location >= 0 && NSMaxRange(range) <= length, "\(start) \(end) \(range) of \(length)")
        }
    }

    @Test func offsetsCountCellsAndNotCharacters() async throws {
        let host = try await HostFixture.showing("a漢字b")
        defer { host.pane.close() }
        try select(host, (1, 0), (4, 0))
        #expect(host.pane.selection
            == HostSelection(text: "漢字", offset: 1, length: 3, origin: CGPoint(x: 10, y: 15)))
    }

    @Test func aRangeThatStartsAboveTheViewportStartsAtItsTopLeft() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        try select(host, (1, 2), (1, 5))
        #expect(host.pane.selection
            == HostSelection(text: "3\nL4\nL5\nL6", offset: 0, length: 11, origin: CGPoint(x: 2, y: 15)))
    }

    /// pointFromPin has no lower limit, so the engine counts cells past the last visible row.
    @Test func aRangeThatEndsBelowTheViewportKeepsItsLength() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        try host.pane.pane?.scrollToTop()
        try select(host, (0, 2), (1, 5))
        #expect(host.pane.selection
            == HostSelection(text: "L3\nL4\nL5\nL6", offset: 20, length: 31, origin: CGPoint(x: 2, y: 49)))
    }

    @Test func aRangeOutsideTheViewportHasTextButNoPlace() async throws {
        let host = try await HostFixture.showing(HostFixture.lines(8))
        defer { host.pane.close() }
        try select(host, (0, 2), (9, 3))
        #expect(host.pane.selection
            == HostSelection(text: "L3\nL4", offset: 0, length: 0, origin: CGPoint(x: -1, y: -1)))
        try host.pane.pane?.scrollToTop()
        try select(host, (0, 4), (1, 4))
        #expect(host.pane.selection
            == HostSelection(text: "L5", offset: 0, length: 0, origin: CGPoint(x: -1, y: -1)))
    }
}
