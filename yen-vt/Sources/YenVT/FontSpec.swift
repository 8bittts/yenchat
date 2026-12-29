import CoreGraphics
import CoreText
import Foundation

public struct FontSpec: Sendable, Equatable {
    var features: PaneFontFeatures?
    private var face: Data?

    init?(face: Data, size: CGFloat) {
        guard let provider = CGDataProvider(data: face as CFData), CGFont(provider) != nil else { return nil }
        self.init(name: "", size: size)
        self.face = face
    }

    public var name: String
    public var size: CGFloat

    public init(name: String, size: CGFloat) {
        self.name = name
        self.size = size
    }

    /// The system monospaced font, with no user font read.
    public static let systemMonospaced = FontSpec(name: "", size: 13)

    func font(bold: Bool, italic: Bool) -> CTFont {
        var base: CTFont
        if let face, let provider = CGDataProvider(data: face as CFData), let graphics = CGFont(provider) {
            base = CTFontCreateWithGraphicsFont(graphics, size, nil, nil)
        } else {
            let named = name.isEmpty ? nil : FontQuery(family: name).fonts().first
            base = named.map { CTFontCreateCopyWithAttributes($0, size, nil, nil) }
                ?? CTFontCreateUIFontForLanguage(.userFixedPitch, size, nil)
                ?? CTFontCreateWithName("Menlo" as CFString, size, nil)
        }
        base = Self.styled(base, size: size, bold: bold, italic: italic)
        return features?.applying(to: base) ?? base
    }

    static func styled(_ base: CTFont, size: CGFloat, bold: Bool, italic: Bool) -> CTFont {
        var traits = CTFontSymbolicTraits()
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        if !traits.isEmpty, let styled = CTFontCreateCopyWithSymbolicTraits(base, size, nil, traits, traits) {
            return styled
        }
        return base
    }

    /// Cell size in points: the advance of "M" and the line height.
    public func cellSize() -> (width: Int, height: Int) {
        let f = font(bold: false, italic: false)
        var glyph = CGGlyph()
        var m: UniChar = 0x4D
        _ = CTFontGetGlyphsForCharacters(f, &m, &glyph, 1)
        var advance = CGSize.zero
        _ = CTFontGetAdvancesForGlyphs(f, .horizontal, &glyph, &advance, 1)
        let height = CTFontGetAscent(f) + CTFontGetDescent(f) + CTFontGetLeading(f)
        return (Int(advance.width.rounded(.up)), Int(height.rounded(.up)))
    }
}

/// A physical frame and its font are already in backing pixels.
enum GlyphRaster: Equatable {
    case points(FontSpec, scale: Int)
    case physical(PhysicalFont)

    var scale: Int {
        switch self {
        case .points(_, let scale): scale
        case .physical: 1
        }
    }

    func validate(_ frame: FrameModel) throws {
        if case .physical(let face) = self,
           frame.cellWidth != face.width || frame.cellHeight != face.height {
            throw VTError.host("Physical frame and font metrics differ")
        }
    }
}
