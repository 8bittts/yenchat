import CoreText
import Foundation

/// What a face says about itself, in physical pixels above its baseline. An absent value has an estimate.
/// The rules are getMetrics in the engine's font/face/coretext.zig and FaceMetrics in font/Metrics.zig.
struct FaceMetrics: Equatable {
    private struct Stroke: Equatable { var position, thickness: CGFloat? }

    let ascent, descent, lineGap, cellWidth: CGFloat
    private let underline, strike: Stroke
    private let cap, ex, ascii: CGFloat
    /// The advance of the ideograph for water, or nil when the face has none that is usable.
    private let ideograph: CGFloat?
    private let size: CGFloat

    init(_ face: CTFont) {
        size = CTFontGetSize(face)
        let unit = size / CGFloat(max(1, CTFontGetUnitsPerEm(face)))
        func table(_ tag: UInt32, _ size: Int) -> Data? {
            guard let data = CTFontCopyTable(face, tag, []) as Data?, data.count >= size else { return nil }
            return data
        }
        func bits(_ table: Data, _ at: Int) -> UInt16 { UInt16(table[at]) << 8 | UInt16(table[at + 1]) }
        func px(_ table: Data, _ at: Int) -> CGFloat { CGFloat(Int16(bitPattern: bits(table, at))) * unit }
        func stroke(_ table: Data?, position: Int, thickness: Int) -> Stroke {
            guard let table else { return Stroke() }
            let place = px(table, position), size = px(table, thickness)
            return Stroke(position: size == 0 && place == 0 ? nil : place, thickness: size == 0 ? nil : size)
        }
        let hhea = table(0x68686561, 10), os2 = table(0x4F532F32, 78)
        if let os2, os2[63] & 0x80 != 0 || hhea.map({ px($0, 4) == 0 && px($0, 6) == 0 }) == true {
            if os2[63] & 0x80 != 0 || px(os2, 68) != 0 || px(os2, 70) != 0 {
                (ascent, descent, lineGap) = (px(os2, 68), px(os2, 70), px(os2, 72))
            } else {
                (ascent, descent, lineGap) = (CGFloat(bits(os2, 74)) * unit, -CGFloat(bits(os2, 76)) * unit, 0)
            }
        } else if let hhea {
            (ascent, descent, lineGap) = (px(hhea, 4), px(hhea, 6), px(hhea, 8))
        } else {
            (ascent, descent, lineGap) = (CTFontGetAscent(face), -CTFontGetDescent(face), CTFontGetLeading(face))
        }
        underline = stroke(table(0x706F7374, 12), position: 8, thickness: 10)
        strike = stroke(os2, position: 28, thickness: 26)
        // Version 2 of OS/2 added the two heights.
        let heights = os2.flatMap { bits($0, 0) >= 2 && $0.count >= 90 ? $0 : nil }
        cap = heights.map { px($0, 88) } ?? CTFontGetCapHeight(face)
        ex = heights.map { px($0, 86) } ?? CTFontGetXHeight(face)
        let chars = Array(UInt16(32)..<127)
        var glyphs = [CGGlyph](repeating: 0, count: chars.count)
        var advances = [CGSize](repeating: .zero, count: chars.count)
        CTFontGetGlyphsForCharacters(face, chars, &glyphs, chars.count)
        _ = CTFontGetAdvancesForGlyphs(face, .horizontal, glyphs, &advances, chars.count)
        cellWidth = advances.reduce(0) { max($0, $1.width) }
        ascii = CTFontGetBoundingRectsForGlyphs(face, .horizontal, glyphs, nil, glyphs.count).height
        ideograph = face.glyph(0x6C34).flatMap { id in
            var glyph = id
            let advance = CTFontGetAdvancesForGlyphs(face, .horizontal, &glyph, nil, 1)
            return CTFontGetBoundingRectsForGlyphs(face, .horizontal, &glyph, nil, 1).width > advance ? nil : advance
        }
    }

    var lineHeight: CGFloat { ascent - descent + lineGap }
    var capHeight: CGFloat { cap > 0 ? cap : 0.75 * ascent }
    var exHeight: CGFloat { ex > 0 ? ex : 0.75 * capHeight }
    private var ideographWidth: CGFloat {
        if let ideograph, ideograph > 0 { return ideograph }
        return min(ascii > 0 ? ascii : 1.5 * capHeight, 2 * cellWidth)
    }

    /// What to multiply the size of `other` with, so that both look equally large. The first measure that the
    /// other face states itself decides, as scaleFactor in the engine's font/Collection.zig.
    func factor(for other: FaceMetrics) -> CGFloat {
        let pair: (CGFloat, CGFloat)
        if other.ideographWidth == other.ideograph {
            pair = (ideographWidth, other.ideographWidth)
        } else if other.ex > 0 {
            pair = (exHeight, other.ex)
        } else if other.cap > 0 {
            pair = (capHeight, other.cap)
        } else {
            pair = (lineHeight, other.lineHeight)
        }
        let factor = (pair.0 / size) / (pair.1 / other.size)
        return factor.isFinite && factor > 0 ? factor : 1
    }

    var underlineThickness: CGFloat {
        if let value = underline.thickness, value > 0 { return value }
        return 0.15 * exHeight
    }
    var strikeThickness: CGFloat {
        if let value = strike.thickness, value > 0 { return value }
        return underlineThickness
    }
    var underlinePosition: CGFloat { underline.position ?? -underlineThickness }
    var strikePosition: CGFloat { strike.position ?? (exHeight + strikeThickness) / 2 }
}
