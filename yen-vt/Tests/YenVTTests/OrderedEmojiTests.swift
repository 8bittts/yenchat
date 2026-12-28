import CoreText
import Foundation
import Metal
import Testing
@testable import YenVT

struct OrderedEmojiTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private typealias Pixel = SIMD4<UInt8>
    private let couple = "👩\u{200D}❤\u{FE0E}\u{200D}👨"
    private let three = "🙂\u{200D}☀\u{200D}🙂"
    private let start = "\u{1B}[?25l\u{1B}[2;3H"
    private let background = Pixel(16, 46, 98, 255)

    private func screen(_ f: InkFixture) throws -> Screen {
        let s = try Screen(f.font)
        try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        try s.core.applyTheme(PaneTheme(foreground: .init(red: 255, green: 255, blue: 255),
            background: .init(red: background.x, green: background.y, blue: background.z), cursor: nil, palette: [:]))
        return s
    }

    // Independently quantized square sbix targets from the pinned physical grids.
    private func box(_ f: InkFixture) throws -> CGRect {
        switch (f.points, f.scale) {
        case (13, 1): return CGRect(x: 0, y: 1, width: 16, height: 15)
        case (13, 2): return CGRect(x: 1, y: 1, width: 30, height: 31)
        case (16, 1): return CGRect(x: 1, y: 1, width: 18, height: 19)
        case (16, 2): return CGRect(x: 0, y: 2, width: 38, height: 37)
        default: throw VTError.host("Unknown emoji grid")
        }
    }

    private func bitmap(_ font: CTFont, _ glyph: CGGlyph, _ rect: CGRect) throws -> [Pixel] {
        let w = Int(rect.width), h = Int(rect.height)
        var id = glyph
        let ink = CTFontGetBoundingRectsForGlyphs(font, .horizontal, &id, nil, 1)
        try #require(id != 0 && ink.width > 0 && ink.width == ink.height)
        let p3 = try #require(CGColorSpace(name: CGColorSpace.displayP3))
        let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
        let ctx = try #require(CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                         bytesPerRow: 4 * w, space: p3, bitmapInfo: info))
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSubpixelPositioning(true)
        ctx.setShouldSubpixelPositionFonts(true)
        ctx.setAllowsFontSubpixelQuantization(false)
        ctx.setShouldSubpixelQuantizeFonts(false)
        ctx.scaleBy(x: rect.width / ink.width, y: rect.height / ink.height)
        var pen = CGPoint(x: -ink.minX, y: -ink.minY)
        CTFontDrawGlyphs(font, &id, &pen, 1, ctx)
        let image = try #require(ctx.makeImage())
        let rgb = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        var pixels = [Pixel](repeating: .zero, count: w * h)
        try pixels.withUnsafeMutableBytes { bytes in
            let context = try #require(CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8,
                bytesPerRow: 4 * w, space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.setBlendMode(.copy)
            context.draw(image, in: CGRect(origin: .zero, size: rect.size))
        }
        try #require(pixels.contains { $0.w == 255 })
        return pixels
    }

    private func reference(_ text: String, _ f: InkFixture) throws -> [(CGRect, [Pixel])] {
        let font = CTFontCreateWithName("Apple Color Emoji" as CFString, CGFloat(f.points * f.scale), nil)
        let units = text.utf16.filter { $0 != 0xFE0E && $0 != 0xFE0F }
        let source = NSAttributedString(string: String(decoding: units, as: UTF16.self),
            attributes: [.init(kCTFontAttributeName as String): font])
        let options = [kCTTypesetterOptionForcedEmbeddingLevel: NSNumber(value: 0)] as CFDictionary
        let setter = try #require(CTTypesetterCreateWithAttributedStringAndOptions(source, options))
        let runs = CTLineGetGlyphRuns(CTTypesetterCreateLine(setter, CFRange())) as! [CTRun]
        try #require(runs.count == 1)
        let run = runs[0], n = CTRunGetGlyphCount(run)
        let face = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
        try #require(CFEqual(face, font) && n == (text == three ? 3 : 2))
        var glyphs = [CGGlyph](repeating: 0, count: n)
        var positions = [CGPoint](repeating: .zero, count: n)
        CTRunGetGlyphs(run, CFRange(), &glyphs)
        CTRunGetPositions(run, CFRange(), &positions)
        try #require(positions[0] == .zero && (positions[1].x == 0) == (text == couple))
        return try zip(glyphs, positions).map { glyph, point in
            let rect = try box(f).offsetBy(dx: point.x.rounded(), dy: -point.y.rounded())
            return (rect, try bitmap(face, glyph, rect))
        }
    }

    private func over(_ ink: Pixel, _ base: Pixel) -> Pixel {
        var result = base
        for channel in 0..<3 {
            let dst = Int(base[channel]) * (255 - Int(ink.w))
            result[channel] = UInt8(clamping: Int(ink[channel]) + (dst + 127) / 255)
        }
        return result
    }

    private func mask(_ color: Pixel, _ a: UInt8, over base: Pixel) -> Pixel {
        var result = base
        for channel in 0..<3 {
            let src = Int(color[channel]) * Int(a), dst = Int(base[channel]) * (255 - Int(a))
            result[channel] = UInt8((src + dst + 2 + src / 256 + dst / 256) / 256)
        }
        return result
    }

    private func paint(_ layers: [(CGRect, [Pixel])], on expected: inout [Pixel], width: Int, grid f: InkFixture) -> Int {
        var shared = 0
        for (rect, pixels) in layers {
            let w = Int(rect.width)
            for (i, ink) in pixels.enumerated() where ink.w > 0 {
                let x = 2 * f.w + Int(rect.minX) + i % w
                let y = f.h + Int(rect.minY) + i / w
                let index = y * width + x
                if expected[index] != background { shared += 1 }
                expected[index] = over(ink, expected[index])
            }
        }
        return shared
    }

    private func compare(_ image: Bitmap, _ expected: [Pixel]) {
        let wrong = expected.indices.filter { i in
            (0..<4).contains { image.rgba[4 * i + $0] != expected[i][$0] }
        }
        #expect(wrong.count == 0, "\(wrong.count) mismatched pixels, first \(wrong.prefix(4))")
    }

    @Test func physicalEmojiDrawsEachGlyphBeforeNeighborInk() throws {
        for f in try InkFixture.cases() {
            let next = try f.reference(88)
            let control = try screen(f).readback(start + "  X")
            func neighbor(_ expected: inout [Pixel]) -> Int {
                var touched = 0
                for (i, a) in next.enumerated() where a > 0 {
                    let index = (f.h + i / f.w) * control.width + 4 * f.w + i % f.w
                    if expected[index] != background { touched += 1 }
                    expected[index] = mask(Pixel(repeating: 255), a, over: expected[index])
                }
                return touched
            }
            let blank = [Pixel](repeating: background, count: control.width * control.height)
            var single = blank
            try #require(neighbor(&single) == 0)
            compare(control, single)
            for text in [couple, three] {
                let s = try screen(f)
                let image = try s.readback(start + text + "X")
                let layout = try #require(s.previous?.layout)
                let row = layout.frame.lines[1].cells
                try #require(row[2].text.utf8.elementsEqual(text.utf8))
                try #require(row[2].wide == 1 && row[3].wide == 2 && row[4].text == "X")
                let layers = try reference(text, f)
                let colors = layout.batches().filter { $0.color.w == 1 }
                #expect(colors.count == layers.count)
                var expected = blank
                let shared = paint(layers, on: &expected, width: image.width, grid: f)
                let touched = neighbor(&expected)
                if text == couple {
                    try #require(shared > 0 && touched == 0)
                } else {
                    try #require(touched > 0)
                }
                compare(image, expected)
            }
        }
    }

    @Test func physicalEmojiRespectsDecorationOrderAndDamage() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let s = try screen(f)
            let layers = try reference(couple, f)
            let plain = try s.readback(start + couple)
            let strike = Pixel(repeating: 255), red = Pixel(255, 0, 0, 255)
            for style in 1...5 {
                let sgr = "\u{1B}[4:\(style)m"
                // Ghostty src/renderer/generic.zig:3005–3009,3276–3376,3408 draws each column in order.
                // Only shaping skips the spacer (src/font/shaper/run.zig:112–115).
                let lead = try Screen(f.font).readback(start + sgr + " ")
                let tail = try Screen(f.font).readback(start + " " + sgr + " ")
                let painted = try s.readback(start + sgr + "\u{1B}[9;58:2::255:0:0m" + couple + "\u{1B}[0m")
                let layout = try #require(s.previous?.layout)
                let cells = layout.frame.lines[1].cells
                try #require(cells[2].wide == 1 && cells[3].wide == 2)
                for cell in cells[2...3] {
                    try #require(StyleBit.underline(cell.flags) == style && cell.flags & StyleBit.strikethrough != 0)
                }
                let colors = layout.batches().filter { $0.color.w == 1 }
                #expect(colors.count == layers.count)
                var pixels = [Pixel](repeating: background, count: painted.width * painted.height)
                for i in pixels.indices { pixels[i] = mask(red, lead.rgba[4 * i], over: pixels[i]) }
                _ = paint(layers, on: &pixels, width: painted.width, grid: f)
                let overlap = pixels.indices.contains { i in
                    tail.rgba[4 * i] > 0 && (0..<3).contains { plain.rgba[4 * i + $0] != background[$0] }
                }
                #expect(overlap)
                for i in pixels.indices {
                    let x = i % painted.width, y = i / painted.width - f.h
                    let struck = (f.strike..<(f.strike + f.scale)).contains(y)
                    if struck && (2 * f.w..<3 * f.w).contains(x) { pixels[i] = strike }
                    pixels[i] = mask(red, tail.rgba[4 * i], over: pixels[i])
                    if struck && (3 * f.w..<4 * f.w).contains(x) { pixels[i] = strike }
                }
                compare(painted, pixels)
                let cleared = try s.readback(start + couple)
                let after = try #require(s.previous?.layout)
                if style == 3 { #expect(layout.rows == [1, 2] && after.rows == [1, 2]) }
                #expect(cleared.rgba.elementsEqual(plain.rgba))
            }
            let erased = try s.readback(start + "  ")
            #expect(s.previous?.layout.rows == [1])
            compare(erased, [Pixel](repeating: background, count: erased.width * erased.height))
        }
    }

    @Test func physicalEmojiGrowthKeepsEarlierColors() throws {
        for f in try InkFixture.cases() where f.points == 16 {
            let s = try screen(f)
            let first = try s.readback(start + "🙂")
            let frame = try #require(s.previous?.layout.frame)
            let second = try s.readback("\u{1B}[3;3H" + couple)
            let extended = try #require(s.previous?.layout.frame)
            let rect = try box(f)
            let side = Int(max(rect.width, rect.height))
            let atlas = try MetalGlyphAtlas(device: s.target.device, raster: .physical(f.font),
                                            side: side, maximum: 2 * side)
            var prior: GlyphPresentation?
            for (snapshot, image) in [(frame, first), (extended, second), (extended, second)] {
                let buffer = try #require(s.queue.makeCommandBuffer())
                let next = try s.pass.encode(snapshot, atlas: atlas, into: s.target, commands: buffer, previous: prior)
                buffer.commit()
                buffer.waitUntilCompleted()
                try #require(buffer.status == .completed)
                var data = [UInt8](repeating: 0, count: image.rgba.count)
                s.target.getBytes(&data, bytesPerRow: image.width * 4,
                                  from: MTLRegionMake2D(0, 0, image.width, image.height), mipmapLevel: 0)
                #expect(data.elementsEqual(image.rgba))
                let size = prior == nil ? side : side * 2
                #expect(atlas.colors.width == size && atlas.colors.height == size && atlas.page.colorSide == size)
                for q in next.layout.batches() where q.color.w == 1 {
                    #expect(q.origin.x >= 0 && q.origin.y >= 0 && q.origin.x + q.rect.z <= size && q.origin.y + q.rect.w <= size)
                }
                prior = next
            }
        }
    }

    @Test func physicalEmojiRejectsPartialClustersWithoutConsumingSpace() throws {
        for f in try InkFixture.cases() where f.points == 16 {
            let rect = try box(f)
            let side = Int(max(rect.width, rect.height))
            let limited = try GlyphPage(raster: .physical(f.font), side: side)
            let only = try screen(f)
            _ = try only.readback(start + couple)
            let one = try #require(only.previous?.layout.frame)
            #expect(throws: GlyphPage.Full.self) { _ = try limited.layout(one, previous: nil) }
            // The first layer is a whole glyph, so it stays for a later cluster. The second one leaves nothing.
            let earlier = try #require(limited.pending.first?.tile)
            #expect(limited.tileCount == 1 && limited.colorSide == side)
            #expect(throws: GlyphPage.Full.self) { _ = try limited.layout(one, previous: nil) }
            #expect(limited.pending.map(\.tile) == [earlier] && limited.tileCount == 1)

            let filled = try GlyphPage(raster: .physical(f.font), side: side * 2)
            for emoji in ["🙂", "😀", "🙃"] { _ = try filled.tile(emoji, flags: 0, wide: true) }
            let original = filled.pending.map(\.tile)
            let retry = try filled.layout(one, previous: nil)
            #expect(retry.page !== filled && retry.page.pending.count == 2)
            // The first layer took the last place. The page that failed keeps its earlier glyphs.
            #expect(filled.pending.map(\.tile).starts(with: original) && filled.tileCount == 4)
        }
    }

    @Test func physicalEmojiCacheKeepsEveryLayerSeparateFromTheUnfittedLine() throws {
        for f in try InkFixture.cases() {
            let s = try screen(f)
            let page = s.atlas.page
            let raw = try page.glyphs(couple, flags: 0)
            let first = try s.readback(start + couple)
            let cold = try #require(s.previous?.layout).batches().filter { $0.color.w == 1 }
            try #require(cold.count == 2)
            #expect(cold.allSatisfy { quad in !raw.contains { quad.origin.x == $0.x && quad.origin.y == $0.y } })
            let count = page.tileCount
            let blank = try s.readback(start + "\u{1B}[8m" + couple + "\u{1B}[0m")
            compare(blank, [Pixel](repeating: background, count: blank.width * blank.height))
            let replay = try s.readback(start + couple)
            let warm = try #require(s.previous?.layout).batches().filter { $0.color.w == 1 }
            #expect(warm.map(\.origin) == cold.map(\.origin) && warm.map(\.rect) == cold.map(\.rect))
            #expect(replay.rgba.elementsEqual(first.rgba) && page.tileCount == count)
            #expect(s.atlas.page === page && page.pending.isEmpty)
        }
    }

    @Test func physicalEmojiRetainsDoubleUnderlineSpillDuringReuseAndErasure() throws {
        let data = try #require(try InkFixture.cases().first).data
        for (points, scale) in [(10, 1), (12, 2)] {
            let font = try PhysicalFont(data: data, points: CGFloat(points), scale: scale)
            let s = try Screen(font)
            try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            _ = try s.readback(start)
            let ink = try s.readback("\u{1B}[4:2;58:2::255:0:0m" + couple + "\u{1B}[0m")
            let layout = try #require(s.previous?.layout)
            #expect(layout.rows == [1, 2] && layout.frame.rowsRebuilt == 1)
            #expect(layout.batches().filter { $0.color.w == 1 }.count == 2)
            _ = try s.readback("\u{1B}[3;3H")
            let changed = try s.readback("\u{1B}[48;2;0;0;255m  \u{1B}[0m")
            #expect(s.previous?.layout.rows == [2])
            _ = try s.readback(start)
            let cleared = try s.readback("  ")
            #expect(s.previous?.layout.rows == [1, 2])
            for x in (2 * font.width)..<(4 * font.width) {
                let y = 2 * font.height
                #expect(ink.pixel(x: x, y: y) == RGB(255, 0, 0))
                #expect(changed.pixel(x: x, y: y) == RGB(255, 0, 0))
                #expect(cleared.pixel(x: x, y: y) == RGB(0, 0, 255))
            }
        }
    }
}
