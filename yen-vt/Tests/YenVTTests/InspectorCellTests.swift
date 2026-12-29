import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// The inspector's "Cell" and "Pages" panels: the engine's src/inspector/widgets/page.zig and pagelist.zig.
struct InspectorCellTests {
    private func core(_ output: String = "", cols: UInt16 = 10, rows: UInt16 = 4) throws -> TerminalCore {
        let core = try TerminalCore(geometry: Geometry(cols: cols, rows: rows, cellWidth: 8, cellHeight: 16),
                                    scrollback: .reference, label: "inspector")
        core.write(Array(output.utf8))
        return core
    }

    @Test func aCellShowsItsContent() throws {
        let core = try core("a\u{1b}[1;31mb\u{1b}[0me\u{301}\u{6F22}")
        let plain = try #require(try core.inspectCell(.active, x: 0, y: 0))
        #expect(plain.content == "codepoint")
        #expect(plain.codepoint == 0x61)
        #expect(plain.combining == [])
        #expect(plain.width == "narrow")
        #expect(plain.style == InspectorSnapshot.Style())
        #expect(plain.link == nil)
        #expect(!plain.protected)
        let red = try #require(try core.inspectCell(.active, x: 1, y: 0))
        #expect(red.style.foreground == .palette(1))
        #expect(red.style.attributes == ["bold"])
        let accent = try #require(try core.inspectCell(.active, x: 2, y: 0))
        #expect(accent.content == "codepoint_grapheme")
        #expect(accent.codepoint == 0x65)
        #expect(accent.combining == [0x301])
        #expect(try core.inspectCell(.active, x: 3, y: 0)?.width == "wide")
        #expect(try core.inspectCell(.active, x: 4, y: 0)?.width == "spacer_tail")
        #expect(try core.inspectCell(.active, x: 5, y: 0)?.codepoint == nil)
    }

    @Test func aCellWithoutTextShowsItsBackground() throws {
        let core = try core("\u{1b}[41m\u{1b}[K\u{1b}[2;1H\u{1b}[48;2;1;2;3m\u{1b}[K")
        let red = try #require(try core.inspectCell(.active, x: 9, y: 0))
        #expect(red.content == "bg_color_palette")
        #expect(red.background == .palette(1))
        let exact = try #require(try core.inspectCell(.active, x: 9, y: 1))
        #expect(exact.content == "bg_color_rgb")
        #expect(exact.background == .rgb(RGB(1, 2, 3)))
        #expect(try core.inspectCell(.active, x: 0, y: 2)?.background == InspectorSnapshot.StyleColor.none)
    }

    @Test func linkProtectionAndPromptMarksOfACell() throws {
        // The parser drops an OSC of more than 2048 bytes (terminal/osc.zig MAX_BUF).
        let long = "https://example.com/" + String(repeating: "a", count: 1900)
        let core = try core("\u{1b}]8;;\(long)\u{1b}\\\u{1b}[1\"qL\u{1b}]8;;\u{1b}\\\u{1b}[0\"q\u{1b}]133;A\u{7}$\u{1b}]133;B\u{7}i")
        let link = try #require(try core.inspectCell(.active, x: 0, y: 0))
        #expect(link.link == long)
        #expect(link.protected)
        #expect(link.semantic == "output")
        // OSC 133;A starts a new row when the cursor is not in the first column.
        #expect(try core.inspectCell(.active, x: 0, y: 1)?.semantic == "prompt")
        #expect(try core.inspectCell(.active, x: 1, y: 1)?.semantic == "input")
        #expect(try core.inspectCell(.active, x: 0, y: 1)?.rowFlags.contains("prompt") == true)
    }

    @Test func rowFlagsNameWhatTheRowHolds() throws {
        let core = try core("0123456789wrapped\r\ne\u{301}\u{1b}[1mb\u{1b}[0m\u{1b}]8;;https://a.example\u{1b}\\L\u{1b}]8;;\u{1b}\\")
        #expect(try core.inspectCell(.active, x: 0, y: 0)?.rowFlags == ["wrap"])
        #expect(try core.inspectCell(.active, x: 0, y: 1)?.rowFlags == ["cont"])
        #expect(try core.inspectCell(.active, x: 0, y: 2)?.rowFlags == ["grapheme", "styled", "link"])
        #expect(try core.inspectCell(.active, x: 0, y: 3)?.rowFlags == [])
    }

    @Test func eachRegionCountsItsOwnRows() throws {
        let core = try core((0..<10).map { "row\($0)" }.joined(separator: "\r\n"))
        func digit(_ region: InspectorRegion, _ y: Int) throws -> UInt32? {
            try core.inspectCell(region, x: 3, y: y)?.codepoint.map { $0 - 0x30 }
        }
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA, value: .init(delta: -2)))
        #expect(try digit(.active, 0) == 6)
        #expect(try digit(.viewport, 0) == 4)
        #expect(try digit(.screen, 9) == 9)
        #expect(try digit(.history, 5) == 5)
        #expect(try core.inspectCell(.history, x: 0, y: 6) == nil)
        #expect(try core.inspectCell(.active, x: 10, y: 0) == nil)
        #expect(try core.inspectCell(.active, x: 0, y: 4) == nil)
        #expect(try core.inspectCell(.active, x: -1, y: 0) == nil)
    }

    @Test func pagesShowRowsRegionsAndTheScrollPosition() throws {
        let core = try core()
        #expect(try core.inspectPages().regions == [.active: 4, .viewport: 4, .screen: 4])
        core.write(Array((0..<10).map { "row\($0)" }.joined(separator: "\r\n").utf8))
        var pages = try core.inspectPages()
        #expect(pages.columns == 10 && pages.rows == 4 && pages.totalRows == 10)
        #expect(pages.pages >= 1)
        #expect(pages.viewport == "active")
        #expect(pages.scrollbar == InspectorPages.Scrollbar(total: 10, offset: 6, length: 4))
        #expect(pages.regions == [.active: 4, .viewport: 4, .screen: 10, .history: 6])
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA, value: .init(delta: -2)))
        pages = try core.inspectPages()
        #expect(pages.viewport == "pin")
        #expect(pages.scrollbar.offset == 4)
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_TOP, value: .init()))
        #expect(try core.inspectPages().viewport == "top")
    }

    @Test func pagesShowTheLimitAndTheMemoryOfTheActiveScreen() throws {
        let core = try core()
        try core.applyScrollback(ScrollbackLimits(maxBytes: 3_000_000, maxLines: 1234))
        let new = try core.inspectPages()
        #expect(new.limitBytes == 3_000_000)
        #expect(new.limitLines == 1234)
        #expect(new.memory.raw > 0)
        #expect(new.memory.resident > 0 && new.memory.resident <= new.memory.raw)
        #expect(new.memory.compressedPages == 0 && new.memory.encoded == 0)
        #expect(new.memory.images == 0)
        // An image of 1x2 RGB pixels takes 6 bytes on the screen that holds it.
        try core.perform { t in
            var limit: UInt64 = 1_000_000
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &limit), "set")
        }
        core.write(Array("\u{1b}_Ga=t,f=24,s=1,v=2,i=7,q=2;AAAAAAAA\u{1b}\\".utf8))
        #expect(try core.inspectPages().memory.images >= 6)
        core.write(Array("\u{1b}[?1049h".utf8))
        #expect(try core.inspectPages().memory.images == 0)
        #expect(try core.inspectPages().totalRows == 4)
    }

    /// The library knows no limit only as SIZE_MAX (terminal.h, SCROLLBACK_MAX_BYTES and SCROLLBACK_MAX_LINES).
    @Test func pagesShowThatThereIsNoLimit() throws {
        let core = try core()
        try core.applyScrollback(ScrollbackLimits(maxBytes: .max, maxLines: nil))
        let pages = try core.inspectPages()
        #expect(pages.limitBytes == nil && pages.limitLines == nil)
        #expect(pages.sections.flatMap(\.rows).filter { $0.label.contains("Limit") }.map(\.value) == ["none", "none"])
    }

    @Test func compressedHistoryIsCountedApart() throws {
        let core = try core(cols: 80, rows: 24)
        core.write(Array(String(repeating: String(repeating: "x", count: 70) + "\r\n", count: 6000).utf8))
        let before = try core.inspectPages().memory
        try #require(before.supportsCompression)
        try core.perform { t in
            var result = GHOSTTY_TERMINAL_COMPRESSION_RESULT_COMPLETE
            try vt(ghostty_terminal_compress(t, GHOSTTY_TERMINAL_COMPRESSION_MODE_FULL, &result), "terminal_compress")
        }
        let after = try core.inspectPages().memory
        #expect(after.compressedPages > 0)
        #expect(after.encoded > 0)
        // The size without compression also counts spare pages (terminal.h primary_virtual_bytes).
        #expect(after.raw >= before.raw)
        #expect(after.resident < before.resident)
    }
}
