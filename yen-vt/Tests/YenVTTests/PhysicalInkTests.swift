import CoreText
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct InkFixture {
    let data: Data
    let points, scale, w, h, bottom, underline, strike: Int
    let inset: CGFloat
    let font: PhysicalFont

    static func cases() throws -> [Self] {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        // JetBrains Mono 2.304, independent Metrics.zig fixtures in physical pixels.
        return try [(13,1,8,17,4,15,9,0.1), (13,2,16,34,8,30,18,0.2),
                    (16,1,10,21,5,18,11,0.2), (16,2,19,42,10,37,22,-0.1)].map { p,s,w,h,b,u,t,x in
            let face = try PhysicalFont(data: data, points: CGFloat(p), scale: s)
            return Self(data: data, points: p, scale: s, w: w, h: h, bottom: b, underline: u,
                        strike: t, inset: CGFloat(x), font: face)
        }
    }

    func frame(decorated: Bool = false, width: Int? = nil) -> FrameModel {
        func row(_ text: String, _ id: UInt64) -> RowModel {
            let cells = text.map { CellModel(text: String($0), foreground: nil, background: nil, flags: 0, wide: 0) }
            return RowModel(id: [id], revision: id, cells: cells, selection: nil)
        }
        var line = row("g   ", 2)
        if decorated {
            for i in 0...1 {
                line.cells[i].flags = 0x140
                line.cells[i].underlineColor = RGB(255, 0, 0)
            }
        }
        let cursor = CursorModel(x: 3, y: 1, visible: true, style: GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue, blinking: false)
        return FrameModel(cols: 4, rows: 2, cellWidth: width ?? w, cellHeight: h, background: RGB(0, 0, 0),
                          foreground: RGB(255, 255, 255), cursorColor: RGB(0, 255, 0),
                          lines: [row("M-> ", 1), line], cursor: cursor, images: [], dirty: "full",
                          rowsRebuilt: 2, rowsReused: 0, held: false)
    }

    func page() throws -> GlyphPage {
        try GlyphPage(raster: .physical(font))
    }

    func reference(_ character: UniChar, arrow: Bool = false) throws -> [UInt8] {
        let provider = try #require(CGDataProvider(data: data as CFData))
        let face = try #require(CGFont(provider))
        let ct = CTFontCreateWithGraphicsFont(face, CGFloat(points * scale), nil, nil)
        var code = character, id = CGGlyph()
        try #require(CTFontGetGlyphsForCharacters(ct, &code, &id, 1))
        if arrow { id = 881 }
        let span = arrow ? 2 * w : w
        var pixels = [UInt8](repeating: 0, count: span * h)
        try pixels.withUnsafeMutableBytes { buf in
            let space = try #require(CGColorSpace(name: CGColorSpace.linearGray))
            let ctx = try #require(CGContext(data: buf.baseAddress, width: span, height: h, bitsPerComponent: 8,
                                            bytesPerRow: span, space: space, bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
            ctx.setShouldSmoothFonts(false)
            ctx.setAllowsFontSubpixelPositioning(true)
            ctx.setShouldSubpixelPositionFonts(true)
            ctx.setAllowsFontSubpixelQuantization(false)
            ctx.setShouldSubpixelQuantizeFonts(false)
            ctx.setFillColor(gray: 1, alpha: 1)
            var pen = CGPoint(x: inset + (arrow ? CGFloat(w) : 0), y: CGFloat(bottom))
            // The engine's font/face/coretext.zig draws into the whole pixels of the outline's box.
            let outline = CTFontGetBoundingRectsForGlyphs(ct, .horizontal, &id, nil, 1)
            ctx.clip(to: outline.offsetBy(dx: pen.x, dy: pen.y).integral)
            CTFontDrawGlyphs(ct, &id, &pen, 1, ctx)
        }
        try #require(pixels.contains { $0 != 0 })
        return pixels
    }
}

struct PhysicalInkTests {
    @Test func physicalMasksMatchCellMetrics() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            for (text, code) in [("M", UniChar(77)), ("g", UniChar(103)), (">", UniChar(62))] {
                let arrow = text == ">"
                let span = arrow ? 2 * f.w : f.w
                let tile = try page.tile(text, flags: 0, substitution: arrow ? GlyphPage.regular(881) : nil)
                let left = tile.dx + (arrow ? f.w : 0)
                let pixels = try #require(page.pending.last).pixels
                var mask = [UInt8](repeating: 0, count: span * f.h)
                for y in 0..<tile.height where (0..<f.h).contains(y + tile.dy) {
                    for x in 0..<tile.width where (0..<span).contains(x + left) {
                        mask[(y + tile.dy) * span + x + left] = pixels[y * tile.width + x]
                    }
                }
                let expected = try f.reference(code, arrow: arrow)
                let diff = zip(mask, expected).filter { $0 != $1 }.count
                #expect(diff == 0)
            }
            let frame = f.frame()
            #expect(try page.ligatures(frame.lines[0], cursor: nil) == [1: 1742, 2: 881])
            let layout = try page.layout(frame, previous: nil)
            let q = layout.batches()
            let w = Int32(f.w), h = Int32(f.h)
            #expect(q.first?.rect == SIMD4<Int32>(0, 0, 4 * w, 2 * h))
            #expect(q.last?.rect == SIMD4<Int32>(3 * w, h + Int32(f.underline), w, 1))
            #expect(try page.layout(frame, previous: layout).shapedRows == 0)
            #expect(throws: VTError.self) { try page.layout(f.frame(width: f.w + 1), previous: nil) }
        }
    }

    @Test func decorationsPreservePaintOrder() throws {
        for f in try InkFixture.cases() {
            let q = try f.page().layout(f.frame(decorated: true), previous: nil).batches()
            try #require(q.map { $0.color.w } == [GlyphQuad.backdrop,0,0,0,2,0,2,2,2,2])
            for (a, b, x) in [(4,6,0), (7,8,f.w)] {
                #expect(q[a].rect == SIMD4<Int32>(Int32(x), Int32(f.h + f.underline), Int32(f.w), Int32(f.scale)))
                #expect(q[a].color == .init(255, 0, 0, 2))
                #expect(q[b].rect == SIMD4<Int32>(Int32(x), Int32(f.h + f.strike), Int32(f.w), Int32(f.scale)))
            }
        }
    }
}

extension PhysicalInkTests {
    @Test func explicitPointGeometryAndFallbackGlyphs() throws {
        for f in try InkFixture.cases() {
            let spec = try #require(FontSpec(face: f.data, size: CGFloat(f.points)))
            let legacy = try GlyphPage(font: spec, scale: f.scale)
            let explicit = f.frame(width: 9)
            let rect = try #require(legacy.layout(explicit, previous: nil).batches().first).rect
            #expect(rect == SIMD4<Int32>(0, 0, Int32(36 * f.scale), Int32(2 * f.h * f.scale)))
            #expect(throws: VTError.self) { try legacy.layout(f.frame(decorated: true), previous: nil) }
            let page = try f.page()
            var decorated = f.frame()
            for style: UInt16 in [2, 3, 4, 5] {
                decorated.lines[0].cells[0].flags = style << 8
                _ = try page.layout(decorated, previous: nil)
            }
            for style: UInt16 in [6, 7] {
                for traits: UInt16 in [0, 0x20, 0x40, 0x60] {
                    decorated.lines[0].cells[0].flags = (style << 8) | traits
                    #expect(throws: VTError.host("Unsupported decoration")) {
                        try page.layout(decorated, previous: nil)
                    }
                }
            }
            for text in ["한", "🙂"] {
                let tile = try page.tile(text, flags: 0)
                try #require(page.pending.last?.pixels.contains { $0 != 0 } == true)
                #expect(tile.intrinsicColor == (text == "🙂"))
            }
            var settings = FontFeatureSetting()
            settings.assign("-calt")
            let off = try PhysicalFont(data: f.data, points: CGFloat(f.points), scale: f.scale, features: settings)
            let disabled = try GlyphPage(raster: .physical(off))
            #expect(try disabled.ligatures(f.frame().lines[0], cursor: nil).isEmpty)
        }
    }
}
