import Testing
@testable import YenVT

struct RowReadTests {
    // screen.h: a cell with a cluster holds its first character only, so neighbors with other marks have equal values.
    @Test func neighborsWithOtherMarksKeepTheirOwnText() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        screen.core.write(Array("e\u{301}e\u{300}e\u{300}ee".utf8))
        let cells = try screen.pipeline.capture().lines[0].cells
        #expect(cells.prefix(6).map { Array($0.text.unicodeScalars) }
            == ["e\u{301}", "e\u{300}", "e\u{300}", "e", "e", ""].map { Array($0.unicodeScalars) })
    }

    // screen.h: GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE and _RGB are cells without text that hold only a color.
    @Test func erasedCellsKeepTheColorOfTheirErasure() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        screen.core.write(Array("\u{1b}[48;2;1;2;3m\u{1b}[2X\u{1b}[2C\u{1b}[48;2;4;5;6m\u{1b}[2X\u{1b}[2C\u{1b}[0mx".utf8))
        let cells = try screen.pipeline.capture().lines[0].cells
        #expect(cells.prefix(6).map(\.background)
            == [RGB(1, 2, 3), RGB(1, 2, 3), RGB(4, 5, 6), RGB(4, 5, 6), nil, nil])
        #expect(cells.prefix(6).map(\.text) == ["", "", "", "", "x", ""])
    }

    // A background does not end a run (font/shaper/run.zig), so it can start in the middle of one.
    @Test func aBackgroundInsideARunIsPainted() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try PhysicalDoubleUnderlineTests.Screen(f.font)
        screen.core.write(Array("ab\u{1b}[48;2;1;2;3mcd\u{1b}[0mef".utf8))
        let frame = try screen.pipeline.capture()
        let page = screen.atlas.page, width = Int32(frame.cellWidth * page.scale)
        let fills = try page.layout(frame, previous: nil).batches().filter { $0.color.x == 1 && $0.color.y == 2 && $0.color.z == 3 }
        #expect(fills.map(\.rect.x) == [2 * width, 3 * width])
    }
}
