import CoreGraphics
import CryptoKit
import Foundation
import Testing
@testable import YenVT

struct DiagonalTests {
    @Test func physicalDiagonalsMatchSampleMasks() throws {
        // SHA-256 over the three tight row-major alpha masks in scalar order.
        // Independent 4x4 pixel-center rectangle samples, composited after quantization.
        let expected = [
            8: "ae1e7bd2797a6427bb077856fdd8de578187b5b942a27677e1e521bbe6e11628",
            16: "76ef71c2de31848069b78ab4ecf7014b23b734709bbc19d5b731538783aba9c5",
            10: "0b59262f8bef901e2e56077fdc5b6b622c8058c5a7fcfaf045a3a590d3dbb71c",
            19: "15c715fbb981b08783b452e764507b28f3935b3f38599307e7d1a4c697d5ab96",
        ]
        let fixtures = try InkFixture.cases()
        #expect(Set(fixtures.map(\.w)) == Set(expected.keys))
        for f in fixtures {
            let page = try f.page()
            for style: UInt16 in [0, 1, 2, 3] {
                var bytes = Data()
                for glyph in ["╱", "╲", "╳"] {
                    let t = try page.tile(glyph, flags: style)
                    let upload = try #require(page.pending.first { $0.tile == t })
                    #expect(!t.intrinsicColor && t.dx == -1 && t.dy == -1)
                    #expect(t.width == f.w + 2 && t.height == f.h + 2)
                    bytes.append(contentsOf: upload.pixels)
                    let count = page.pending.count
                    let hit = try page.tile(glyph, flags: style | StyleBit.inverse)
                    #expect(hit == t && page.pending.count == count)
                }
                let digest = Data(SHA256.hash(data: bytes)).map { String(format: "%02x", $0) }.joined()
                #expect(digest == expected[f.w])
            }
        }
    }

    @Test func diagonalDamageIncludesOldAndNewInk() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            func frame(_ glyph: String, _ rev: UInt64, neighbor: Int? = nil) -> FrameModel {
                let lines = (0..<5).map { i in
                    let cell = CellModel(text: i == 2 ? glyph : " ", foreground: nil, background: nil, flags: 0, wide: 0)
                    return RowModel(id: [UInt64(i)], revision: i == 2 ? rev : 0, cells: [cell],
                                    selection: i == neighbor ? 0...0 : nil)
                }
                return FrameModel(cols: 1, rows: 5, cellWidth: f.w, cellHeight: f.h, background: RGB(0, 0, 0),
                                  foreground: RGB(255, 255, 255), cursorColor: nil, lines: lines, cursor: nil,
                                  images: [], dirty: "partial", rowsRebuilt: 1, rowsReused: 4, held: false)
            }
            let blank = try page.layout(frame(" ", 0), previous: nil)
            let ink = try page.layout(frame("╳", 1), previous: blank)
            let erased = try page.layout(frame(" ", 2), previous: ink)
            #expect(ink.rows == [1, 2, 3] && erased.rows == [1, 2, 3])
            let tile = try page.tile("╳", flags: 0)
            for row in [1, 3] {
                let changed = try page.layout(frame("╳", 1, neighbor: row), previous: ink)
                #expect(changed.rows == [row])
                let parts = changed.batches().filter { $0.color.w == 0 }
                try #require(parts.count == 1)
                let y = row == 1 ? 2 * f.h - 1 : 3 * f.h
                #expect(parts[0].rect == SIMD4<Int32>(-1, Int32(y), Int32(f.w + 2), 1))
                #expect(Int(parts[0].origin.y) == tile.y + (row == 1 ? 0 : tile.height - 1))
            }
        }
    }

    @Test func diagonalScopePreservesFontRendering() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            func mask(_ p: GlyphPage, _ text: String, wide: Bool = false, glyph: CGGlyph? = nil) throws -> [UInt8] {
                let tile = try p.tile(text, flags: 0, substitution: glyph, wide: wide)
                return try #require(p.pending.first { $0.tile == tile }).pixels
            }
            let normal = try mask(page, "╱")
            let wide = try mask(page, "╱", wide: true)
            let combined = try mask(page, "╱\u{0301}")
            let point = try mask(GlyphPage(font: #require(FontSpec(face: f.data, size: CGFloat(f.points))), scale: f.scale), "╱")
            #expect(normal != wide && normal != combined && normal != point)
            let forced = try mask(page, "╱", glyph: 40)
            let other = try mask(page, "E", glyph: 40)
            #expect(forced == other && forced != normal)
        }
    }

    @Test func rejectedDiagonalKeepsShelfSize() throws {
        for f in try InkFixture.cases() {
            let page = try GlyphPage(raster: .physical(f.font), side: 4, maximum: f.h)
            do {
                _ = try page.tile("╳", flags: 0)
                Issue.record("Diagonal overhang must fit in the atlas")
            } catch is GlyphPage.Full {
                #expect(page.tileCount == 0 && page.pending.isEmpty && page.maskSide == 4)
            }
        }
    }
}
