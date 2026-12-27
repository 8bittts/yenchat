import CoreText
import Foundation

/// The primary face sets the grid. Distances are physical pixels.
struct PhysicalFont: Equatable {
    struct Styles: Sendable, Equatable {
        var variations = FontVariationSetting()
        var bold, italic, boldItalic: Data?
        /// The styles that may be drawn from another face when the family lacks them.
        var synthetic: Set<FontVariationSetting.Face> = [.bold, .italic, .boldItalic]
        /// The families after the first one, in the user's order.
        var families = [String]()
        var fallbacks = FallbackFonts.bundled
        /// Whether the cursor ends a run, so that a ligature under it opens.
        var breaksAtCursor = true

        static func == (lhs: Self, rhs: Self) -> Bool {
            guard lhs.synthetic == rhs.synthetic, lhs.breaksAtCursor == rhs.breaksAtCursor,
                  lhs.families == rhs.families, lhs.fallbacks === rhs.fallbacks,
                  lhs.bold == rhs.bold, lhs.italic == rhs.italic, lhs.boldItalic == rhs.boldItalic else { return false }
            // A parsed NaN must compare equal to itself when deciding whether to keep an atlas.
            return FontVariationSetting.Face.allCases.allSatisfy { role in
                lhs.variations[role].elementsEqual(rhs.variations[role]) {
                    $0.tag == $1.tag && $0.value.bitPattern == $1.value.bitPattern
                }
            }
        }
    }

    let points: CGFloat
    let metrics: FaceMetrics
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
    var iconHeight: CGFloat { faceHeight }
    /// The height of an icon with room for one cell.
    var iconHeightAlone: CGFloat { (2 * metrics.capHeight + faceHeight) / 3 }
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
        self.points = points
        self.settings = settings
        self.styles = styles
        let size = Self.pixels(Float(points), scale: scale)
        guard size > 0 else { throw VTError.host("Font size underflow") }
        unvaried = try Self.load(data, size: size)
        let varied = Self.applying(styles.variations[role], to: unvaried)
        let face = settings?.applying(to: varied) ?? varied
        metrics = FaceMetrics(face)
        // The engine's font/Metrics.zig calc centers the face in the rounded cell.
        let h = max(1, metrics.lineHeight.rounded()), natural = metrics.lineGap / 2 - metrics.descent
        let bottom = max(0, (natural - (h - metrics.lineHeight) / 2).rounded())
        guard CTFontGetSize(face) == size, h <= 65535, bottom <= h, metrics.cellWidth <= 65535 else {
            throw VTError.host("Unsupported physical font metrics")
        }
        displayScale = scale
        font = face
        advance = metrics.cellWidth
        faceHeight = metrics.lineHeight
        faceY = bottom - natural
        width = max(1, Int(metrics.cellWidth.rounded()))
        height = Int(h)
        baseline = Int(bottom)
        // Sprites can use a quarter cell below the cell. An underline moves up to stay in it.
        let limit = height + height / 4
        func rows(_ position: CGFloat, _ thickness: CGFloat) -> (top: Int, count: Int) {
            (Int(min(max(0, (h - bottom - position).rounded()), CGFloat(limit))),
             Int(min(max(1, ceil(thickness)), CGFloat(limit))))
        }
        let line = rows(metrics.underlinePosition, metrics.underlineThickness)
        let top = min(line.top, limit - line.count)
        underline = top..<(top + line.count)
        let middle = rows(metrics.strikePosition, metrics.strikeThickness)
        strike = middle.top..<min(limit, middle.top + middle.count)
    }

    /// The engine's font/face.zig keeps points in single precision. A Mac has 72 dots per inch for each scale.
    private static func pixels(_ points: Float, scale: Int) -> CGFloat { CGFloat(points * Float(72 * scale) / 72) }

    /// `font` at the size that makes its characters as large as this face's.
    func matching(_ font: CTFont) -> CTFont {
        let factor = Float(metrics.factor(for: FaceMetrics(font)))
        return CTFontCreateCopyWithAttributes(font, Self.pixels(Float(points) * factor, scale: displayScale), nil, nil)
    }

    /// The order is completeStyles in the engine's font/Collection.zig.
    func styled(_ role: FontVariationSetting.Face) throws -> TextFace {
        if role == .regular { return TextFace(font: font) }
        if let own = try member(role) { return TextFace(font: own) }
        guard styles.synthetic.contains(role) else { return TextFace(font: font) }
        switch role {
        case .regular, .bold: return .thickened(font, points: points)
        case .italic: return .slanted(font)
        case .boldItalic:
            if let bold = try member(.bold) { return .slanted(bold) }
            return try .thickened(styled(.italic).font, points: points)
        }
    }

    /// The family's own face for a style, or the regular face when it has axis values for that style.
    private func member(_ role: FontVariationSetting.Face) throws -> CTFont? {
        let data = role == .bold ? styles.bold : role == .italic ? styles.italic : styles.boldItalic
        // Symbolic trait lookup can carry the regular face's coordinates into the selected style.
        let size = CTFontGetSize(unvaried)
        let selected = try data.map { try Self.load($0, size: size) }
            ?? Self.sibling(of: unvaried, bold: role != .italic, italic: role != .bold)
        guard selected != nil || !styles.variations[role].isEmpty else { return nil }
        let varied = Self.applying(styles.variations[role], to: selected ?? unvaried)
        let result = settings?.applying(to: varied) ?? varied
        guard CTFontGetSize(result) == size else { throw VTError.host("Unsupported physical font metrics") }
        return result
    }

    private static func sibling(of font: CTFont, bold: Bool, italic: Bool) -> CTFont? {
        var wanted = CTFontSymbolicTraits()
        if bold { wanted.insert(.traitBold) }
        if italic { wanted.insert(.traitItalic) }
        guard let found = CTFontCreateCopyWithSymbolicTraits(font, CTFontGetSize(font), nil, wanted, wanted),
              CTFontGetSymbolicTraits(found).isSuperset(of: wanted) else { return nil }
        return found
    }

    static func load(_ data: Data, size: CGFloat) throws -> CTFont {
        guard let provider = CGDataProvider(data: data as CFData), let graphics = CGFont(provider) else {
            throw VTError.host("Invalid font data")
        }
        return CTFontCreateWithGraphicsFont(graphics, size, nil, nil)
    }

    static func applying(_ coordinates: [FontVariationSetting.Coordinate], to base: CTFont) -> CTFont {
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
