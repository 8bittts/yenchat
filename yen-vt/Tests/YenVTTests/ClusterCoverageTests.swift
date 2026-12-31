import CoreText
import Foundation
import Testing
@testable import YenVT

struct ClusterCoverageTests {
    @Test func clusterWidthAndInkFollowFontCoverage() throws {
        try VTLibrary.bootstrap()
        // unicode/grapheme.zig and props_uucode.zig determine width before font selection.
        let colors = ["🇺", "🇺🇸", "🇯🇵", "👍", "👍🏽", "☝🏾", "❤️", "1️⃣", "#️⃣",
                      "👨‍👩‍👧‍👦", "🧑🏽‍💻", "🏳️‍🌈", "🙂\u{fe0e}"]
        let missing = ["🙂\u{301}", "🙂\u{20dd}", "🙂\u{323}", "🙂\u{301}\u{323}",
                       "👍🏽\u{301}", "🇺🇸\u{301}", "👨‍👩‍👧‍👦\u{301}",
                       "❤️\u{301}", "1️⃣\u{301}", "❤️\u{323}", "1️⃣\u{323}",
                       "⚙️\u{300}", "🏳️‍🌈\u{301}", "☀️\u{20dd}", "👩🏽‍💻\u{308}"]
        // Resolve the text heart before a missing combining mark loads another fallback face.
        // The fallback-cluster reference checks the reverse order against the engine, including edge pixels.
        let cases = [("❤︎", 1)] + (colors + missing).map { ($0, 2) } +
            [("⌚︎", 1), ("☕︎", 1), ("e\u{301}", 1), ("\u{301}", 0)]
        for f in try InkFixture.cases() {
            let g = Geometry(cols: 10, rows: UInt16(cases.count + 2),
                             cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: g, scrollback: .reference, label: "clusters")
            try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            core.write(Array(("\u{1b}[?25l\r\n" + cases.map { $0.0 + "X" }.joined(separator: "\r\n")).utf8))
            let frame = try pipe.capture()
            let page = try f.page()
            let quads = try page.layout(frame, previous: nil).batches()
            for (i, pair) in cases.enumerated() {
                let (text, n) = pair
                let row = frame.lines[i + 1].cells
                #expect(row[n].text == "X")
                if n == 0 { continue }
                #expect(row[0].wide == (n == 2 ? 1 : 0))
                if n == 2 { #expect(row[1].wide == 2) }
                let projected = row[0].text
                let replacement = try page.replacement(symbol: text.unicodeScalars.first != "1")
                let expected = text == "🙂\u{fe0e}" ? "🙂" : text
                #expect(projected.utf8.elementsEqual(expected.utf8))
                let t = try page.tile(projected, flags: 0, wide: n == 2)
                let u = try #require(page.pending.first { $0.tile == t })
                if missing.contains(text) {
                    let ref = try #require(page.pending.first { $0.tile == replacement })
                    #expect(!t.intrinsicColor)
                    #expect(u.pixels.elementsEqual(ref.pixels))
                    #expect(t.dx == replacement.dx && t.dy == replacement.dy)
                } else {
                    #expect(t.intrinsicColor == colors.contains(text))
                    #expect(t != replacement)
                }
                var right = 0, ink = 0, chroma = 0
                for j in 0..<(t.height * t.width) where u.pixels[(j + 1) * t.depth - 1] > 0 {
                    ink += 1
                    if t.intrinsicColor && u.pixels[4 * j] != u.pixels[4 * j + 2] { chroma += 1 }
                    if j % t.width + t.dx >= n * f.w { right += 1 }
                }
                if colors.contains(text) && text != "🇺" { #expect(chroma > 0) }
                #expect(ink > 0)
                #expect(quads.contains { $0.origin.x == t.x && $0.origin.y == t.y && $0.rect.y == (i + 1) * f.h + t.dy })
                #expect(right == 0)
            }
        }
    }
}

extension ClusterCoverageTests {
    @Test func keycapAdvanceDoesNotClipTextFallback() throws {
        try VTLibrary.bootstrap()
        let plain = "1\u{20e3}", emoji = "1\u{fe0f}\u{20e3}"
        for f in try InkFixture.cases() {
            let g = Geometry(cols: 8, rows: 3, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: g, scrollback: .reference, label: "keycap")
            try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            core.write(Array("\u{1b}[?25l\(plain)X\r\n\(emoji)X\r\n❤X".utf8))
            let frame = try pipe.capture()
            let page = try f.page()
            let quads = try page.layout(frame, previous: nil).batches()
            for (row, text) in [plain, emoji, "❤"].enumerated() {
                let cells = frame.lines[row].cells
                let wide = text == emoji
                #expect(cells[0].text.utf8.elementsEqual(text.utf8))
                #expect(cells[0].wide == (wide ? 1 : 0))
                #expect(cells[wide ? 2 : 1].text == "X")
                let tile = try page.tile(text, flags: 0, wide: wide)
                #expect(tile.intrinsicColor == wide)
                let upload = try #require(page.pending.first { $0.tile == tile })
                #expect(quads.contains { $0.origin == SIMD2(Int32(tile.x), Int32(tile.y)) &&
                    $0.rect.x == tile.dx && $0.rect.y == row * f.h + tile.dy })
                let ink = (0..<(tile.width * tile.height)).filter { upload.pixels[($0 + 1) * tile.depth - 1] > 0 }
                let right = try #require(ink.map { $0 % tile.width + tile.dx }.max())
                if wide { #expect(right < 2 * f.w) }
                // The base digit has no symbol constraint. Only assert overhang when the face has it.
                if text == plain {
                    let attrs = [NSAttributedString.Key(kCTFontAttributeName as String): f.font.font]
                    let line = CTLineCreateWithAttributedString(NSAttributedString(string: plain, attributes: attrs))
                    if CTLineGetImageBounds(line, nil).maxX + f.inset > CGFloat(f.w + 1) {
                        #expect(right >= f.w)
                    }
                }
            }
        }
    }
}
