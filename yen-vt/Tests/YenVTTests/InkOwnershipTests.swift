import CoreText
import Foundation
import Testing
@testable import YenVT

struct InkOwnershipTests {
    private func project(_ text: String, _ f: InkFixture) throws -> FrameModel {
        try VTLibrary.bootstrap()
        let g = Geometry(cols: 12, rows: 5, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
        let core = try TerminalCore(geometry: g, scrollback: .reference, label: "ownership")
        try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
        core.write(Array(("\u{1b}[?25l\u{1b}[3;3H->" + text + "X").utf8))
        return try pipeline.capture()
    }

    @Test func neighborsKeepTheirCellOrigins() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            let samples = ["🙂", "❤\u{FE0E}", "❤\u{FE0F}", "©️", "1️⃣", "1\u{20e3}", "🇺", "🇺🇸",
                           "🧑🏽‍💻", "👍🏽", "🙂\u{FE0E}", "🙂\u{301}", "⚙", "☀", "☕", "🏳️‍🌈"]
            for text in samples {
                let frame = try project(text, f)
                let line = frame.lines[2]
                let cell = line.cells[4]
                let width = cell.wide == 1 ? 2 : 1
                let q = try page.layout(frame, previous: nil).batches()
                if text == "🙂\u{301}" {
                    try #require(cell.text.utf8.elementsEqual(text.utf8))
                    try #require(width == 2 && line.cells[5].wide == 2)
                    let replacement = try page.tile("\u{fffd}", flags: cell.flags)
                    let tile = try page.tile(text, flags: cell.flags, wide: true)
                    let ref = try #require(page.pending.first { $0.tile == replacement })
                    let actual = try #require(page.pending.first { $0.tile == tile })
                    try #require(ref.pixels.contains { $0 > 0 })
                    #expect(!tile.intrinsicColor)
                    #expect(actual.pixels.elementsEqual(ref.pixels))
                    #expect(tile.width == replacement.width && tile.height == replacement.height)
                    // Preserve the nominal left bearing of U+FFFD, including its antialiased fringe.
                    #expect(ref.pixels.indices.allSatisfy {
                        ref.pixels[$0] == 0 || $0 % replacement.width + replacement.dx < 2 * f.w
                    })
                    #expect(q.contains { $0.color.w == 0 && $0.origin.x == tile.x &&
                        $0.origin.y == tile.y && $0.rect.x == 4 * f.w + replacement.dx &&
                        $0.rect.y == 2 * f.h + replacement.dy })
                }
                var outside = 0, total = 0
                for item in q where item.color.w == 1 {
                    let upload = try #require(page.pending.first { $0.tile.intrinsicColor &&
                        $0.tile.x == item.origin.x && $0.tile.y == item.origin.y })
                    for i in stride(from: 3, to: upload.pixels.count, by: 4) where upload.pixels[i] != 0 {
                        let x = Int(item.rect.x) + (i / 4) % upload.tile.width - 4 * f.w
                        let y = Int(item.rect.y) + (i / 4) / upload.tile.width - 2 * f.h
                        total += 1
                        if !(0..<(f.w * width)).contains(x) || !(0..<f.h).contains(y) { outside += 1 }
                    }
                }
                if width == 2 && text != "🙂\u{301}" { #expect(total > 0) }
                #expect(line.cells[4 + width].text == "X")
                #expect(outside == 0)
            }
        }
    }

    @Test func combiningMarksMatchCoreTextAcrossCellEdges() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            let clusters = ["e\u{301}", "é", "a\u{301}\u{301}\u{301}", "A\u{302}\u{308}\u{301}\u{327}",
                            "x\u{20dd}", "i\u{323}\u{323}\u{323}"]
            for text in clusters {
                let frame = try project(text, f)
                let cell = frame.lines[2].cells[4]
                try #require(cell.text.utf8.elementsEqual(text.utf8))
                let tile = try page.tile(text, flags: cell.flags)
                let upload = try #require(page.pending.first { $0.tile == tile })
                let w = 5 * f.w, h = 5 * f.h
                var actual = [UInt8](repeating: 0, count: w * h)
                for y in 0..<tile.height {
                    for x in 0..<tile.width {
                        let px = x + tile.dx + 2 * f.w, py = y + tile.dy + 2 * f.h
                        if (0..<w).contains(px) && (0..<h).contains(py) {
                            actual[py * w + px] = upload.pixels[y * tile.width + x]
                        }
                    }
                }
                var expected = [UInt8](repeating: 0, count: w * h)
                try expected.withUnsafeMutableBytes { raw in
                    let space = try #require(CGColorSpace(name: CGColorSpace.linearGray))
                    let ctx = try #require(CGContext(data: raw.baseAddress, width: w, height: h,
                        bitsPerComponent: 8, bytesPerRow: w, space: space, bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
                    ctx.setShouldSmoothFonts(false)
                    ctx.setAllowsFontSubpixelPositioning(true)
                    ctx.setShouldSubpixelPositionFonts(true)
                    ctx.setAllowsFontSubpixelQuantization(false)
                    ctx.setShouldSubpixelQuantizeFonts(false)
                    ctx.setFillColor(gray: 1, alpha: 1)
                    ctx.textPosition = CGPoint(x: CGFloat(2 * f.w) + f.inset, y: CGFloat(2 * f.h + f.bottom))
                    let attrs = [NSAttributedString.Key(kCTFontAttributeName as String): f.font.font]
                    let ct = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
                    CTLineDraw(ct, ctx)
                }
                try #require(expected.contains { $0 != 0 })
                let diff = zip(actual, expected).filter { $0 != $1 }.count
                #expect(diff == 0)
            }
        }
    }

    @Test func partialDamageIncludesOldAndNewInk() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            let text = "a\u{301}\u{301}\u{301}"
            let frame = try project(text, f)
            let full = try page.layout(frame, previous: nil)
            let tile = try page.tile(text, flags: 0)
            let upload = try #require(page.pending.first { $0.tile == tile })
            try #require(tile.dy < 0 && upload.pixels.prefix(-tile.dy * tile.width).contains { $0 > 0 })
            func selecting(_ row: Int) -> FrameModel {
                var lines = frame.lines
                lines[row].selection = 4...4
                return FrameModel(cols: frame.cols, rows: frame.rows, cellWidth: f.w, cellHeight: f.h,
                    background: frame.background, foreground: frame.foreground, cursorColor: frame.cursorColor,
                    lines: lines, cursor: frame.cursor, images: [], dirty: "partial", rowsRebuilt: 0,
                    rowsReused: frame.rows, held: false)
            }
            let above = try page.layout(selecting(1), previous: full)
            #expect(above.rows == [1])
            let parts = above.batches().filter { $0.color.w == 0 }
            try #require(parts.count == 1)
            #expect(parts[0].origin == SIMD2<Int32>(Int32(tile.x), Int32(tile.y)))
            #expect(parts[0].rect.w == -tile.dy)
            let selected = try page.layout(selecting(2), previous: full)
            #expect(selected.rows.contains(1) && selected.rows.contains(2))
            #expect(selected.batches().contains { $0.origin.x == tile.x && $0.origin.y == tile.y &&
                $0.color == SIMD4<UInt8>(frame.background.r, frame.background.g, frame.background.b, 0) })
        }
    }
}
