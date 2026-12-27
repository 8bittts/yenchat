import CoreText
import Foundation

/// The primary face sets the grid. Distances are physical pixels.
struct PhysicalFont: Equatable {
    struct Styles: Sendable, Equatable {
        var variations = FontVariationSetting()
        var bold, italic, boldItalic: Data?

        static func == (lhs: Self, rhs: Self) -> Bool {
            guard lhs.bold == rhs.bold, lhs.italic == rhs.italic, lhs.boldItalic == rhs.boldItalic else { return false }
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
        let metrics = FaceMetrics(face)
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

    func styled(_ role: FontVariationSetting.Face) throws -> CTFont {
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
        guard CTFontGetSize(result) == size else {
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
