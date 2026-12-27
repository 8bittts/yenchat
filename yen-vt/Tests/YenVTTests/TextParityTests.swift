import CoreText
import Foundation
import Testing
@testable import YenVT

struct TextParityTests {
    /// The fixture face with bytes of one table replaced in memory.
    private func fixture(_ tag: String, _ edit: (inout Data, Range<Int>) -> Void) throws -> Data {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        var data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        func u32(_ at: Int) -> Int { data[at..<(at + 4)].reduce(0) { $0 << 8 | Int($1) } }
        let count = Int(data[4]) << 8 | Int(data[5])
        let record = try #require((0..<count).map { 12 + 16 * $0 }.first { data[$0..<($0 + 4)].elementsEqual(tag.utf8) })
        let start = u32(record + 8)
        edit(&data, start..<(start + u32(record + 12)))
        return data
    }

    private func frame(_ text: String, _ font: PhysicalFont) throws -> FrameModel {
        try VTLibrary.bootstrap()
        let g = Geometry(cols: 6, rows: 3, cellWidth: UInt32(font.width), cellHeight: UInt32(font.height))
        let core = try TerminalCore(geometry: g, scrollback: .reference, label: "parity")
        try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        core.write(Array(("\u{1b}[?25l" + text + "X").utf8))
        return try pipe.capture()
    }

    private func pixels(_ text: String, _ page: GlyphPage) throws -> (tile: GlyphTile, pixels: [UInt8]) {
        let tile = try page.tile(text, flags: 0)
        return (tile, try #require(page.pending.first { $0.tile == tile }).pixels)
    }

    // face/coretext.zig getMetrics measures the 95 printable ASCII advances and reads no monospace trait.
    @Test func faceWithoutTheMonospaceFlagStillOpens() throws {
        var data = try fixture("post") { bytes, table in
            bytes.replaceSubrange((table.lowerBound + 12)..<(table.lowerBound + 16), with: [0, 0, 0, 0])
        }
        let panose = try fixture("OS/2") { bytes, table in bytes[table.lowerBound + 35] = 0 }
        let original = try fixture("OS/2") { _, _ in }
        for i in panose.indices where panose[i] != original[i] { data[i] = panose[i] }
        let provider = try #require(CGDataProvider(data: data as CFData))
        let face = CTFontCreateWithGraphicsFont(try #require(CGFont(provider)), 13, nil, nil)
        try #require(!CTFontGetSymbolicTraits(face).contains(.traitMonoSpace))
        let font = try PhysicalFont(data: data, points: 13, scale: 2)
        #expect(font.width == 16 && font.height == 34 && font.baseline == 8)
    }

    // face/coretext.zig:710 and Metrics.zig:190: a zero thickness means 15% of the 0.55 em ex height, rounded up.
    @Test func zeroUnderlineThicknessUsesTheEstimate() throws {
        let data = try fixture("post") { bytes, table in
            bytes.replaceSubrange((table.lowerBound + 10)..<(table.lowerBound + 12), with: [0, 0])
        }
        for (scale, rows) in [(1, 15..<17), (2, 30..<33)] {
            let font = try PhysicalFont(data: data, points: 13, scale: scale)
            #expect(font.underline == rows)
        }
    }

    // Collection.zig completeStyles and face/coretext.zig synthesize a style that the family does not have.
    @Test func familyWithoutStylesGetsSyntheticOnes() throws {
        let data = try fixture("name") { bytes, table in
            let name = Array("JetBrains".utf8)
            for old: [UInt8] in [name, name.flatMap { [0, $0] }] {
                while let hit = bytes.range(of: Data(old), in: table) { bytes[hit.upperBound - 1] = UInt8(ascii: "q") }
            }
        }
        let font = try PhysicalFont(data: data, points: 13, scale: 2)
        try #require(CTFontCopyFamilyName(font.font) as String == "JetBrainq Mono")
        let page = try GlyphPage(raster: .physical(font))
        let regular = try pixels("H", page)
        for flags in [StyleBit.bold, StyleBit.italic, StyleBit.bold | StyleBit.italic] {
            let tile = try page.tile("H", flags: flags)
            let styled = try #require(page.pending.last { $0.tile == tile }).pixels
            #expect(styled != regular.pixels, "style \(flags) draws the regular face")
        }
    }

    // SharedGrid.zig:458 fits every color glyph to its cells. U+1F321 and U+1F3F3 take one cell.
    @Test func narrowColorEmojiStaysInItsCell() throws {
        for f in try InkFixture.cases() {
            for text in ["\u{1F321}", "\u{1F3F3}"] {
                let cell = try frame(text, f.font).lines[0].cells[0]
                try #require(cell.text == text && cell.wide == 0)
                let (tile, bytes) = try pixels(text, try f.page())
                try #require(tile.intrinsicColor)
                let outside = (0..<(tile.width * tile.height)).filter {
                    bytes[4 * $0 + 3] > 0 && !(0..<f.w).contains($0 % tile.width + tile.dx)
                }
                #expect(outside.isEmpty, "\(f.points)pt@\(f.scale)x: \(outside.count) pixels outside the cell")
            }
        }
    }

    // discovery.zig refuses LastResort, and run.zig then shapes U+FFFD.
    @Test func characterWithoutAFontDrawsTheReplacement() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            let missing = try pixels("\u{0378}", page), replacement = try pixels("\u{FFFD}", page)
            #expect(missing.pixels == replacement.pixels)
        }
    }

    // run.zig:278 shapes the Kitty placeholder as a space.
    @Test func kittyPlaceholderDrawsNothing() throws {
        for f in try InkFixture.cases() {
            let cell = try frame("\u{10EEEE}", f.font).lines[0].cells[0]
            try #require(cell.text == "\u{10EEEE}")
            let bytes = try pixels(cell.text, try f.page()).pixels
            #expect(bytes.allSatisfy { $0 == 0 })
        }
    }

    // terminal/page.zig keeps 64 added codepoints in a cell. No such cell may stop the whole frame.
    @Test func wideClusterDoesNotStopTheFrame() throws {
        let data = try fixture("name") { _, _ in }
        let font = try PhysicalFont(data: data, points: 48, scale: 2)
        let model = try frame("e" + String(repeating: "\u{1D165}", count: 64), font)
        try #require(model.lines[0].cells[0].text.unicodeScalars.count == 65)
        // MetalGlyphAtlas uses pages of 1024 to 4096 pixels.
        let page = try GlyphPage(raster: .physical(font), side: 1024, maximum: 4096)
        #expect(throws: Never.self) { try page.layout(model, previous: nil) }
    }

    // sprite/draw/block.zig: the full block fills the cell and the shades are flat 25, 50 and 75%.
    @Test func blockElementsFillTheCell() throws {
        for f in try InkFixture.cases() {
            for (text, value) in [("█", 0xFF), ("░", 0x40), ("▒", 0x80), ("▓", 0xC0)] as [(String, UInt8)] {
                let (tile, bytes) = try pixels(text, try f.page())
                #expect(tile.dx == 0 && tile.dy == 0 && tile.width == f.w && tile.height == f.h)
                #expect(bytes.allSatisfy { $0 == value })
            }
        }
    }

    // face/coretext.zig isColorGlyph asks for each glyph. A color table that covers no glyph colors no text.
    @Test func faceWithAColorTableKeepsItsTextColor() throws {
        var data = try fixture("prep") { bytes, table in
            // SVG version 0, a document list at byte 10, no entries.
            bytes.replaceSubrange(table, with: [UInt8](repeating: 0, count: table.count))
            bytes[table.lowerBound + 5] = 10
        }
        let record = try #require((0..<Int(data[5])).map { 12 + 16 * $0 }
            .first { data[$0..<($0 + 4)].elementsEqual("prep".utf8) })
        data.replaceSubrange(record..<(record + 4), with: Array("SVG ".utf8))
        let font = try PhysicalFont(data: data, points: 13, scale: 2)
        try #require(CTFontGetSymbolicTraits(font.font).contains(.traitColorGlyphs))
        let (tile, _) = try pixels("M", try GlyphPage(raster: .physical(font)))
        #expect(!tile.intrinsicColor)
        #expect(GlyphRun.shape("->", font: font.font) == [1742, 881])
    }
}
