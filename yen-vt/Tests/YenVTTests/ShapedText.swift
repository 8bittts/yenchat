import CoreText
import Foundation
import Testing
@testable import YenVT

extension GlyphPage {
    /// The glyphs of a row that are not the character's own glyph. Only a run gives them.
    func ligatures(_ row: RowModel, cursor: Int?) throws -> [Int: CGGlyph] {
        let grid = try #require(physical), roles: [FontVariationSetting.Face] = [.regular, .bold, .italic, .boldItalic]
        var result = [Int: CGGlyph]()
        let shaped = substitutions(row, cursor: cursor)
        for column in row.cells.indices {
            guard let glyphs = shaped[column], glyphs.count == 1, case .face(let style, 0) = glyphs[0].face,
                  let scalar = row.cells[column].text.unicodeScalars.first,
                  try grid.styled(roles[style]).font.glyph(scalar.value).map(UInt32.init) != glyphs[0].glyph
            else { continue }
            result[column] = CGGlyph(glyphs[0].glyph)
        }
        return result
    }

    /// What the engine draws for a cluster of two cells that no font covers. A symbol's U+FFFD fits its cells, as
    /// the reference comparison shows for U+1F642 U+0301.
    func replacement(symbol: Bool) throws -> GlyphTile {
        let glyph = try #require(regularFont.glyph(0xFFFD))
        let placed = PlacedGlyph(face: .face(style: 0, position: 0), glyph: UInt32(glyph),
                                 constraint: symbol ? GlyphConstraint(size: .fit) : .none, cells: 2)
        return try tile("\u{FFFD}", flags: 0, substitution: [placed])
    }

    static func regular(_ glyph: CGGlyph) -> [PlacedGlyph] {
        [PlacedGlyph(face: .face(style: 0, position: 0), glyph: UInt32(glyph), constraint: .none, cells: 1)]
    }
}

/// One mask for each glyph of a cluster. The engine draws them apart, at whole pixels from the cell
/// (font/shaper/coretext.zig, x_offset and y_offset).
enum ShapedLayers {
    static func masks(_ text: String, font: CTFont, at origin: CGPoint, width: Int, height: Int) throws -> [[UInt8]] {
        let source = NSAttributedString(string: text, attributes: [.init(kCTFontAttributeName as String): font])
        let runs = CTLineGetGlyphRuns(CTLineCreateWithAttributedString(source)) as! [CTRun]
        try #require(runs.count == 1)
        let count = CTRunGetGlyphCount(runs[0])
        var glyphs = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
        CTRunGetGlyphs(runs[0], CFRange(), &glyphs)
        CTRunGetPositions(runs[0], CFRange(), &positions)
        return try zip(glyphs, positions).map { glyph, position in
            var mask = [UInt8](repeating: 0, count: width * height)
            try mask.withUnsafeMutableBytes { raw in
                let space = try #require(CGColorSpace(name: CGColorSpace.linearGray))
                let ctx = try #require(CGContext(data: raw.baseAddress, width: width, height: height,
                    bitsPerComponent: 8, bytesPerRow: width, space: space, bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
                ctx.setShouldSmoothFonts(false)
                ctx.setAllowsFontSubpixelPositioning(true)
                ctx.setShouldSubpixelPositionFonts(true)
                ctx.setAllowsFontSubpixelQuantization(false)
                ctx.setShouldSubpixelQuantizeFonts(false)
                ctx.setFillColor(gray: 1, alpha: 1)
                let point = CGPoint(x: origin.x + position.x.rounded(), y: origin.y + position.y.rounded())
                CTFontDrawGlyphs(font, [glyph], [point], 1, ctx)
            }
            return mask
        }
    }

    /// White ink of `mask` over the gray `base`, with the rounding of the GPU's 8-bit target.
    static func white(_ mask: [UInt8], over base: [UInt8]) -> [UInt8] {
        zip(mask, base).map { a, below in
            let src = 255 * Int(a), dst = Int(below) * (255 - Int(a))
            return UInt8((src + dst + 2 + src / 256 + dst / 256) / 256)
        }
    }
}
