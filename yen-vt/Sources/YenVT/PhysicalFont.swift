import CoreText
import Foundation

/// A single data-backed face at its raster size. Distances are physical pixels.
struct PhysicalFont: Equatable {
    let displayScale: Int
    let settings: PaneFontFeatures?
    let font: CTFont
    let width, height: Int
    /// Ghostty measures its cell baseline from the bottom and sprite rows from the top.
    let baseline: Int
    var topBaseline: Int { height - baseline }
    let advance, faceHeight, faceY: CGFloat
    var inset: CGFloat { (CGFloat(width) - advance) / 2 }
    let underline, strike: Range<Int>

    init(data: Data, points: CGFloat, scale: Int, features: FontFeatureSetting = .init()) throws {
        try self.init(data: data, points: points, scale: scale, settings: PaneFontFeatures(features))
    }

    init(data: Data, points: CGFloat, scale: Int, settings: PaneFontFeatures?) throws {
        guard points.isFinite, points > 0, points <= 512, scale == 1 || scale == 2 else {
            throw VTError.host("Invalid font size or display scale")
        }
        self.settings = settings
        guard let provider = CGDataProvider(data: data as CFData), let graphics = CGFont(provider) else {
            throw VTError.host("Invalid font data")
        }
        // face.zig computes the raster size with single-precision points and 72 dpi per scale on macOS.
        let size = CGFloat(Float(points) * Float(72 * scale) / 72)
        guard size > 0 else { throw VTError.host("Font size underflow") }
        let base = CTFontCreateWithGraphicsFont(graphics, size, nil, nil)
        let face = settings?.applying(to: base) ?? base
        let unsupported = VTError.host("Unsupported physical font metrics")
        guard CTFontGetSize(face) == size, CTFontGetSymbolicTraits(face).contains(.traitMonoSpace),
              let os2 = CTFontCopyTable(face, 0x4F532F32, []) as Data?, os2.count >= 74,
              let post = CTFontCopyTable(face, 0x706F7374, []) as Data?, post.count >= 12,
              let hhea = CTFontCopyTable(face, 0x68686561, []) as Data?, hhea.count >= 10,
              CTFontGetUnitsPerEm(face) > 0 else { throw unsupported }
        displayScale = scale
        font = face
        let unit = size / CGFloat(CTFontGetUnitsPerEm(face))
        func px(_ table: Data, _ offset: Int) -> CGFloat {
            let bits = UInt16(table[offset]) << 8 | UInt16(table[offset + 1])
            return CGFloat(Int16(bitPattern: bits)) * unit
        }
        // face/coretext.zig prefers OS/2 typo metrics when USE_TYPO_METRICS is set.
        let typo = os2[63] & 0x80 != 0 || (px(hhea, 4) == 0 && px(hhea, 6) == 0)
        let ascent = typo ? px(os2, 68) : px(hhea, 4)
        let descent = typo ? px(os2, 70) : px(hhea, 6)
        let gap = typo ? px(os2, 72) : px(hhea, 8)
        let raw = ascent - descent + gap
        let h = raw.rounded()
        let natural = gap / 2 - descent
        let bottom = (natural - (h - raw) / 2).rounded()
        let chars = Array(UInt16(32)..<127)
        var glyphs = [CGGlyph](repeating: 0, count: chars.count)
        var advances = [CGSize](repeating: .zero, count: chars.count)
        guard CTFontGetGlyphsForCharacters(face, chars, &glyphs, chars.count) else { throw unsupported }
        _ = CTFontGetAdvancesForGlyphs(face, .horizontal, glyphs, &advances, chars.count)
        guard let widest = advances.map(\.width).max(), (1...65535).contains(widest.rounded()),
              (1...65535).contains(h), (0...h).contains(bottom), ascent > descent else { throw unsupported }
        advance = widest
        faceHeight = raw
        faceY = bottom - natural
        width = Int(widest.rounded())
        height = Int(h)
        baseline = Int(bottom)
        func rows(_ position: CGFloat, _ thickness: CGFloat) throws -> Range<Int> {
            let top = (h - bottom - position).rounded()
            let end = top + ceil(thickness)
            guard thickness > 0, top >= 0, end <= h else { throw unsupported }
            return Int(top)..<Int(end)
        }
        underline = try rows(px(post, 8), px(post, 10))
        strike = try rows(px(os2, 28), px(os2, 26))
    }
}
