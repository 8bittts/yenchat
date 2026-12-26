import CoreText
import Foundation
import Testing
@testable import YenVT

struct EmojiInkTests {
    // Square sbix targets from SharedGrid.zig, Glyph.zig and face/coretext.zig.
    // Render into the quantized rectangle as a BGRA Display P3 bitmap, then compare alpha only.
    private func reference(_ f: InkFixture, _ run: CTRun) throws -> [UInt8] {
        let box: CGRect
        switch (f.points, f.scale) {
        case (13, 1): box = CGRect(x: 0, y: 1, width: 16, height: 15)
        case (13, 2): box = CGRect(x: 1, y: 1, width: 30, height: 31)
        case (16, 1): box = CGRect(x: 1, y: 1, width: 18, height: 19)
        case (16, 2): box = CGRect(x: 0, y: 2, width: 38, height: 37)
        default: throw VTError.host("Missing emoji fixture")
        }
        let face = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
        var id = CGGlyph()
        CTRunGetGlyphs(run, CFRange(location: 0, length: 1), &id)
        let bounds = CTFontGetBoundingRectsForGlyphs(face, .horizontal, &id, nil, 1)
        try #require(bounds.width > 0 && bounds.width == bounds.height)
        let w = Int(box.width), h = Int(box.height)
        var data = [UInt8](repeating: 0, count: 4 * w * h)
        try data.withUnsafeMutableBytes { buffer in
            let space = try #require(CGColorSpace(name: CGColorSpace.displayP3))
            let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
            let ctx = try #require(CGContext(data: buffer.baseAddress, width: w, height: h,
                bitsPerComponent: 8, bytesPerRow: 4 * w, space: space, bitmapInfo: info))
            ctx.setShouldSmoothFonts(false)
            ctx.setAllowsFontSubpixelPositioning(true)
            ctx.setShouldSubpixelPositionFonts(true)
            ctx.setAllowsFontSubpixelQuantization(false)
            ctx.setShouldSubpixelQuantizeFonts(false)
            ctx.scaleBy(x: box.width / bounds.width, y: box.height / bounds.height)
            var pen = CGPoint(x: -bounds.minX, y: -bounds.minY)
            CTFontDrawGlyphs(face, &id, &pen, 1, ctx)
        }
        var mask = [UInt8](repeating: 0, count: 2 * f.w * f.h)
        for i in 0..<(w * h) {
            mask[(Int(box.minY) + i / w) * 2 * f.w + Int(box.minX) + i % w] = data[4 * i + 3]
        }
        try #require(mask.contains(255))
        return mask
    }

    @Test func wideColorInkFitsTheProjectedGrid() throws {
        try VTLibrary.bootstrap()
        for f in try InkFixture.cases() {
            let geometry = Geometry(cols: 10, rows: 5, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: geometry, scrollback: .reference, label: "emoji")
            try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            let examples = ["🙂", "❤\u{FE0F}", "❤\u{FE0E}"]
            let text = examples.map { "->" + $0 + "X" }.joined(separator: "\r\n")
            core.write(Array(("\u{1b}[?25l\r\n" + text).utf8))
            let frame = try pipeline.capture()
            let page = try f.page()
            // A cached unconstrained glyph must not satisfy a two-column lookup.
            for text in examples { _ = try page.tile(text, flags: 0) }
            let quads = try page.layout(frame, previous: nil).batches()
            for (index, example) in examples.enumerated() {
                let row = index + 1
                let line = frame.lines[row]
                let cell = line.cells[2]
                let attrs = [NSAttributedString.Key(kCTFontAttributeName as String): f.font.font]
                let ct = CTLineCreateWithAttributedString(NSAttributedString(string: cell.text, attributes: attrs))
                let runs = CTLineGetGlyphRuns(ct) as! [CTRun]
                #expect(cell.text.utf8.elementsEqual(example.utf8))
                #expect(page.substitutions(line, cursor: nil) == [0: 1742, 1: 881])
                let isText = index == 2
                #expect(line.cells[isText ? 3 : 4].text == "X")
                let color = quads.filter { $0.color.w == 1 && Int($0.rect.y + $0.rect.w / 2) / f.h == row }
                if isText {
                    #expect(cell.wide == 0)
                    #expect(color.isEmpty)
                    let mono = try page.tile(example, flags: 0)
                    let mask = try #require(page.pending.first { $0.tile == mono })
                    #expect(!mono.intrinsicColor && mask.pixels.contains { $0 != 0 })
                    #expect(quads.contains { $0.color.w == 0 && $0.rect.x == 2 * f.w + mono.dx &&
                        $0.rect.y == row * f.h + mono.dy && $0.origin == SIMD2(Int32(mono.x), Int32(mono.y)) })
                    continue
                }
                #expect(cell.wide == 1 && line.cells[3].wide == 2)
                try #require(color.count == 1)
                let q = color[0]
                let upload = try #require(page.pending.first { $0.tile.intrinsicColor &&
                    $0.tile.x == q.origin.x && $0.tile.y == q.origin.y })
                let tile = upload.tile
                #expect(stride(from: 0, to: upload.pixels.count, by: 4).contains {
                    upload.pixels[$0] != upload.pixels[$0 + 2]
                })
                try #require(runs.count == 1 && CTRunGetGlyphCount(runs[0]) == 1)
                let expected = try reference(f, runs[0])
                var actual = [UInt8](repeating: 0, count: expected.count)
                var outside = 0, count = 0
                for y in 0..<tile.height {
                    for x in 0..<tile.width where upload.pixels[(y * tile.width + x) * 4 + 3] > 0 {
                        let px = Int(q.rect.x) - 2 * f.w + x
                        let py = Int(q.rect.y) - row * f.h + y
                        if !(0..<(2 * f.w)).contains(px) || !(0..<f.h).contains(py) {
                            outside += 1
                        } else {
                            actual[py * 2 * f.w + px] = upload.pixels[(y * tile.width + x) * 4 + 3]
                        }
                        count += 1
                    }
                }
                let diff = zip(actual, expected).filter { $0 != $1 }.count
                if let dir = Fixture.evidence {
                    let name = "alpha-\(f.points)-\(f.scale)-\(index)"
                    try Data(actual).write(to: dir.appendingPathComponent(name + "-atlas.raw"))
                    try Data(expected).write(to: dir.appendingPathComponent(name + "-reference.raw"))
                }
                #expect(diff == 0)
                #expect(count > 0)
                #expect(outside == 0)
            }
        }
    }
}
