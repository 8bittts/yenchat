import CoreText
import Foundation

/// The primary face sets the grid. Distances are physical pixels.
struct PhysicalFont: Equatable {
    struct Styles: Sendable, Equatable {
        var variations = FontVariationSetting()
        var bold, italic, boldItalic: Data?
        /// The styles that may be drawn from another face when the family lacks them.
        var synthetic: Set<FontVariationSetting.Face> = [.bold, .italic, .boldItalic]
        /// The styles that the user turned off. They use the regular faces.
        var disabled: Set<FontVariationSetting.Face> = []
        /// The installed faces of the user's families, in the user's order. Nil when the pane's font data is the family.
        /// Without a regular one, the font data is YEN's own font.
        var chosen: [FontVariationSetting.Face: [InstalledFace]]?
        var fallbacks = FallbackFonts.none
        var adjustments = GridMetrics.Adjustments()
        /// The strength of font smoothing, or nil for the plain outline.
        var thicken: UInt8?
        /// The families that the user chose for some characters. A later entry wins.
        var codepoints = [CodepointFamily]()
        /// Whether the cursor ends a run, so that a ligature under it opens.
        var breaksAtCursor = true

        static func == (lhs: Self, rhs: Self) -> Bool {
            guard lhs.synthetic == rhs.synthetic, lhs.disabled == rhs.disabled, lhs.breaksAtCursor == rhs.breaksAtCursor,
                  lhs.chosen == rhs.chosen, lhs.adjustments == rhs.adjustments,
                  lhs.thicken == rhs.thicken, lhs.codepoints == rhs.codepoints, lhs.fallbacks === rhs.fallbacks,
                  lhs.bold == rhs.bold, lhs.italic == rhs.italic, lhs.boldItalic == rhs.boldItalic else { return false }
            // A parsed NaN must compare equal to itself when deciding whether to keep an atlas.
            return FontVariationSetting.Face.allCases.allSatisfy { role in
                lhs.variations[role].elementsEqual(rhs.variations[role]) {
                    $0.tag == $1.tag && $0.value.bitPattern == $1.value.bitPattern
                }
            }
        }
    }

    struct CodepointFamily: Sendable, Equatable {
        let characters: ClosedRange<UInt32>
        let family: String
    }

    /// The text styles by their flag bits.
    static let roles: [FontVariationSetting.Face] = [.regular, .bold, .italic, .boldItalic]

    let points: CGFloat
    let metrics: FaceMetrics
    let displayScale: Int
    let settings: PaneFontFeatures?
    let styles: Styles
    private let unvaried: CTFont
    let font: CTFont
    let grid: GridMetrics
    var width: Int { grid.width }
    var height: Int { grid.height }
    /// Ghostty measures its cell baseline from the bottom and sprite rows from the top.
    var baseline: Int { grid.baseline }
    var topBaseline: Int { height - baseline }
    var advance: CGFloat { grid.faceWidth }
    var faceHeight: CGFloat { grid.faceHeight }
    var faceY: CGFloat { grid.faceY }
    var inset: CGFloat { (CGFloat(width) - advance) / 2 }
    /// The rows of each line, cut to the quarter cell that a sprite can use outside its cell.
    let underline, strike, overline: Range<Int>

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
        let chosen = styles.chosen?[role]?.first.map { CTFontCreateCopyWithAttributes($0.font, size, nil, nil) }
        unvaried = try chosen ?? Self.load(data, size: size)
        // The user's axis values are for the user's family.
        let varied = chosen != nil || styles.chosen == nil ? Self.applying(styles.variations[role], to: unvaried) : unvaried
        let face = settings?.applying(to: varied) ?? varied
        metrics = FaceMetrics(face)
        grid = GridMetrics(metrics, adjusting: styles.adjustments)
        guard CTFontGetSize(face) == size, metrics.lineHeight <= 65535, metrics.cellWidth <= 65535,
              grid.baseline <= 65535 else {
            throw VTError.host("Unsupported physical font metrics")
        }
        displayScale = scale
        font = face
        let extra = grid.height / 4, limit = grid.height + extra
        // An underline moves up to stay whole. The other lines are cut.
        let thickness = min(grid.underlineThickness, limit), top = min(grid.underlineTop, limit - thickness)
        underline = top..<(top + thickness)
        func rows(_ top: Int, _ thickness: Int) -> Range<Int> {
            let first = min(max(-extra, top), limit)
            return first..<min(max(first, top + thickness), limit)
        }
        strike = rows(grid.strikeTop, grid.strikeThickness)
        overline = rows(grid.overlineTop, grid.overlineThickness)
    }

    /// The engine's font/face.zig keeps points in single precision. A Mac has 72 dots per inch for each scale.
    private static func pixels(_ points: Float, scale: Int) -> CGFloat { CGFloat(points * Float(72 * scale) / 72) }

    /// `font` at the size that makes its characters as large as this face's.
    func matching(_ font: CTFont) -> CTFont {
        let factor = Float(metrics.factor(for: FaceMetrics(font)))
        return CTFontCreateCopyWithAttributes(font, Self.pixels(Float(points) * factor, scale: displayScale), nil, nil)
    }

    /// The first family's face for a style.
    func styled(_ role: FontVariationSetting.Face) throws -> TextFace {
        if role == .regular || styles.disabled.contains(role) { return TextFace(font: font) }
        return try faces()[Self.roles.firstIndex(of: role)!].first ?? TextFace(font: font)
    }

    /// The user's faces for each style, best first.
    func faces() throws -> [[TextFace]] {
        guard let chosen = styles.chosen else {
            return completed(try Self.roles.map { try member($0).map { [TextFace(font: $0)] } ?? [] })
        }
        return completed(Self.roles.map { role in
            (chosen[role] ?? []).map { face in
                let sized = CTFontCreateCopyWithAttributes(face.font, CTFontGetSize(unvaried), nil, nil)
                let varied = Self.applying(styles.variations[role], to: sized)
                return TextFace(font: settings?.applying(to: varied) ?? varied)
            }
        })
    }

    /// Fills each style that no family has, as completeStyles in the engine's font/Collection.zig. A style that is
    /// turned off can still be the base of another one. A font of only color glyphs has no text to slant.
    private func completed(_ faces: [[TextFace]]) -> [[TextFace]] {
        guard let regular = faces[0].first(where: {
            !CTFontGetSymbolicTraits($0.font).contains(.traitColorGlyphs) || $0.font.glyph(0x41) != nil
        }) else { return faces }
        let font = regular.font, bold = faces[1].first
        func missing(_ role: FontVariationSetting.Face, _ face: @autoclosure () -> TextFace) -> [TextFace] {
            [styles.synthetic.contains(role) ? face() : regular]
        }
        var result = faces
        if faces[1].isEmpty { result[1] = missing(.bold, .thickened(font, points: points)) }
        if faces[2].isEmpty { result[2] = missing(.italic, .slanted(font)) }
        if faces[3].isEmpty {
            result[3] = missing(.boldItalic, bold.map { .slanted($0.font) } ?? .thickened(result[2][0].font, points: points))
        }
        return result
    }

    /// The family's own face for a style, or the regular face when it has axis values for that style.
    private func member(_ role: FontVariationSetting.Face) throws -> CTFont? {
        if role == .regular { return font }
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
