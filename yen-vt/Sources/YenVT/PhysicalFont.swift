import CoreText
import Foundation

/// The primary face sets the grid. Distances are physical pixels.
struct PhysicalFont: Equatable {
    struct Styles: Sendable, Equatable {
        var variations = FontVariationSetting()
        var bold, italic, boldItalic: Data?
        var disabled: Set<FontVariationSetting.Face> = []

        static func == (lhs: Self, rhs: Self) -> Bool {
            guard lhs.disabled == rhs.disabled, lhs.bold == rhs.bold, lhs.italic == rhs.italic,
                  lhs.boldItalic == rhs.boldItalic else { return false }
            // A parsed NaN must compare equal to itself when deciding whether to keep an atlas.
            return FontVariationSetting.Face.allCases.allSatisfy { role in
                lhs.variations[role].elementsEqual(rhs.variations[role]) {
                    $0.tag == $1.tag && $0.value.bitPattern == $1.value.bitPattern
                }
            }
        }
    }

    let displayScale: Int
    let settings: PaneFontFeatures?
    let styles: Styles
    private let unvaried: CTFont
    let font: CTFont
    let width, height: Int
    /// Ghostty measures its cell baseline from the bottom and sprite rows from the top.
    let baseline: Int
    var topBaseline: Int { height - baseline }
    let advance, faceHeight, faceY: CGFloat
    var inset: CGFloat { (CGFloat(width) - advance) / 2 }
    let underline, strike: Range<Int>

    init(data: Data, points: CGFloat, scale: Int, features: FontFeatureSetting = .init(),
         variations: FontVariationSetting = .init(), face: FontVariationSetting.Face = .regular) throws {
        try self.init(data: data, points: points, scale: scale, settings: PaneFontFeatures(features),
                      styles: Styles(variations: variations), face: face)
    }

    init(data: Data, points: CGFloat, scale: Int, settings: PaneFontFeatures?,
         styles: Styles = .init(), face role: FontVariationSetting.Face = .regular) throws {
        guard points.isFinite, points > 0, points <= 512, scale == 1 || scale == 2 else {
            throw VTError.host("Invalid font size or display scale")
        }
        self.settings = settings
        self.styles = styles
        // face.zig computes the raster size with single-precision points and 72 dpi per scale on macOS.
        let size = CGFloat(Float(points) * Float(72 * scale) / 72)
        guard size > 0 else { throw VTError.host("Font size underflow") }
        unvaried = try Self.load(data, size: size)
        let varied = Self.applying(styles.variations[role], to: unvaried)
        let face = settings?.applying(to: varied) ?? varied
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
        func rows(_ position: CGFloat, _ thickness: CGFloat, padding: Int = 0) throws -> Range<Int> {
            let top = (h - bottom - position).rounded()
            let end = top + ceil(thickness)
            guard thickness > 0, top >= 0, end <= h + CGFloat(padding) else { throw unsupported }
            return Int(top)..<Int(end)
        }
        underline = try rows(px(post, 8), px(post, 10), padding: height / 4)
        strike = try rows(px(os2, 28), px(os2, 26))
    }

    func styled(_ role: FontVariationSetting.Face) throws -> CTFont {
        if styles.disabled.contains(role) { return font }
        let data: Data?
        switch role {
        case .regular: return font
        case .bold: data = styles.bold
        case .italic: data = styles.italic
        case .boldItalic: data = styles.boldItalic
        }
        // Symbolic trait lookup can carry the regular face's coordinates into the selected style.
        let size = CTFontGetSize(unvaried)
        let selected = try data.map { try Self.load($0, size: size) }
            ?? FontSpec.styled(unvaried, size: size, bold: role != .italic, italic: role != .bold)
        let varied = Self.applying(styles.variations[role], to: selected)
        let result = settings?.applying(to: varied) ?? varied
        guard CTFontGetSize(result) == size, CTFontGetSymbolicTraits(result).contains(.traitMonoSpace) else {
            throw VTError.host("Unsupported physical font metrics")
        }
        return result
    }

    private static func load(_ data: Data, size: CGFloat) throws -> CTFont {
        guard let provider = CGDataProvider(data: data as CFData), let graphics = CGFont(provider) else {
            throw VTError.host("Invalid font data")
        }
        return CTFontCreateWithGraphicsFont(graphics, size, nil, nil)
    }

    private static func applying(_ coordinates: [FontVariationSetting.Coordinate], to base: CTFont) -> CTFont {
        guard !coordinates.isEmpty, let axes = CTFontCopyVariationAxes(base) as? [[String: Any]],
              !axes.isEmpty else { return base }
        var descriptor = CTFontCopyFontDescriptor(base)
        for (index, coordinate) in coordinates.enumerated() {
            let id = coordinate.tag.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
            guard let axis = axes.first(where: { $0[kCTFontVariationAxisIdentifierKey as String] as? UInt32 == id }),
                  let lower = axis[kCTFontVariationAxisMinimumValueKey as String] as? Double,
                  let upper = axis[kCTFontVariationAxisMaximumValueKey as String] as? Double,
                  lower.isFinite, upper.isFinite, lower <= upper else {
                // In the engine's CoreText sequence an unsupported final axis leaves the original face.
                if index == coordinates.count - 1 { return base }
                continue
            }
            let value = coordinate.value.isNaN ? lower : min(upper, max(lower, coordinate.value))
            descriptor = CTFontDescriptorCreateCopyWithVariation(descriptor, NSNumber(value: id), value)
        }
        return CTFontCreateCopyWithAttributes(base, 0, nil, descriptor)
    }
}
