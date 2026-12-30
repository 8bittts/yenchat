import CoreText
import Foundation

/// The faces of a pane's text, and which one draws a character.
/// The order is getIndex in the engine's font/CodepointResolver.zig.
final class FaceList {
    enum Presentation { case text, emoji }

    enum Index: Hashable {
        case sprite
        case face(style: Int, position: Int)
    }

    private struct Entry {
        let face: TextFace
        /// The user did not choose this face, so its color must be the one that the character asks for.
        let fallback: Bool
        let colors: ColorGlyphs
        /// What the shaper gives CoreText with each text of the face.
        let attributes: CFDictionary

        init(_ face: TextFace, fallback: Bool) {
            self.face = face
            self.fallback = fallback
            colors = ColorGlyphs(face.font)
            attributes = [kCTFontAttributeName: face.font] as CFDictionary
        }

        func covers(_ scalar: UInt32, _ wanted: Presentation?) -> Bool {
            guard let glyph = face.font.glyph(scalar) else { return false }
            return wanted.map { colors.contains(glyph) == ($0 == .emoji) } ?? true
        }
    }

    private struct Query: Hashable {
        let scalar: UInt32
        let style: Int
        let presentation: Presentation?

        func hash(into hasher: inout Hasher) {
            hasher.combine(scalar << 2 | UInt32(style))
            hasher.combine(presentation)
        }
    }

    private let grid: PhysicalFont
    private var entries: [[Entry]]
    private let options = TextShaper.options
    /// The style that draws each style. A disabled one has the regular faces.
    private let styles: [Int]
    private var known: [Query: Index?] = [:]
    /// The same for a character below 128 without a presentation, by character and style.
    private(set) var ascii = [Index??](repeating: nil, count: 4 * 128)
    private var chosen: [String: Index?] = [:]

    init(_ grid: PhysicalFont) throws {
        self.grid = grid
        styles = (0..<4).map { grid.styles.disabled.contains(PhysicalFont.roles[$0]) ? 0 : $0 }
        entries = try grid.faces().map { $0.map { Entry($0, fallback: false) } }
        if entries[0].isEmpty { add(grid.font) }
        for style in 0..<4 {
            let (bold, italic) = (style & 1 != 0, style & 2 != 0)
            add(grid.styles.fallbacks.text(bold: bold, italic: italic).map(grid.matching), to: style)
        }
        add(grid.styles.fallbacks.symbols().map(sized))
        add(FontQuery(family: "Apple Color Emoji").fonts().first.map(sized))
    }

    func face(_ style: Int, _ position: Int) -> TextFace { entries[style][position].face }

    func hasColor(_ glyph: CGGlyph, style: Int, position: Int) -> Bool {
        entries[style][position].colors.contains(glyph)
    }

    /// The caller asks for the bitmap test only after `hasColor`.
    func isBitmap(style: Int, position: Int) -> Bool { entries[style][position].colors.bitmaps }

    func shape(_ run: TextRun) -> [ShapedGlyph] {
        guard case .face(let style, let position) = run.face else {
            return run.units.map { ShapedGlyph(cell: Int32($0.cell), glyph: $0.scalar, x: 0, y: 0) }
        }
        return TextShaper.shape(run, attributes: entries[style][position].attributes, options: options)
    }

    /// The user's font features also apply to a face that the user did not name.
    private func add(_ font: CTFont?, to style: Int = 0, fallback: Bool = true) {
        guard let font else { return }
        entries[style].append(Entry(TextFace(font: grid.settings?.applying(to: font) ?? font), fallback: fallback))
    }

    private func sized(_ font: CTFont) -> CTFont {
        CTFontCreateCopyWithAttributes(font, CTFontGetSize(grid.font), nil, nil)
    }

    private static func isSprite(_ scalar: UInt32) -> Bool {
        (0x2500...0x257F).contains(scalar) || Sprite.covers(scalar)
    }

    func index(_ scalar: UInt32, style: Int, presentation: Presentation?) -> Index? {
        let place = Int(scalar) << 2 | style, style = styles[style]
        let table = scalar < 128 && presentation == nil
        if table, let hit = ascii[place] { return hit }
        let query = Query(scalar: scalar, style: style, presentation: presentation)
        if let hit = known[query] { return hit }
        let result = find(query)
        known[query] = .some(result)
        if table { ascii[place] = .some(result) }
        return result
    }

    /// Whether a face can draw a character of a cluster. A sprite stands only for a character without marks.
    func covers(_ index: Index, _ scalar: UInt32, _ wanted: Presentation?) -> Bool {
        guard case .face(let style, let position) = index else { return false }
        return entries[style][position].covers(scalar, wanted)
    }

    private func find(_ query: Query) -> Index? {
        let scalar = query.scalar, style = query.style
        if let face = override(scalar) { return face }
        if Self.isSprite(scalar) { return .sprite }
        let emoji = Unicode.Scalar(scalar)?.properties.isEmojiPresentation == true
        let wanted = query.presentation ?? (emoji ? .emoji : .text)
        if let hit = entries[style].firstIndex(where: {
            $0.covers(scalar, $0.fallback || query.presentation != nil ? wanted : nil)
        }) { return .face(style: style, position: hit) }
        // A regular face of the list looks better than another family in the right style.
        if style != 0 { return index(scalar, style: 0, presentation: query.presentation) }
        if let found = discover(scalar, wanted) { return found }
        return entries[0].firstIndex { $0.covers(scalar, nil) }.map { .face(style: 0, position: $0) }
    }

    /// The user's own face for a character. It comes before a sprite.
    private func override(_ scalar: UInt32) -> Index? {
        guard let family = grid.styles.codepoints.last(where: { $0.characters.contains(scalar) })?.family else { return nil }
        if chosen[family] == nil {
            let font = FontQuery(family: family).fonts().first
            add(font.map(grid.matching), fallback: false)
            chosen[family] = .some(font == nil ? nil : .face(style: 0, position: entries[0].count - 1))
        }
        guard let face = chosen[family] ?? nil, covers(face, scalar, nil) else { return nil }
        return face
    }

    private func discover(_ scalar: UInt32, _ wanted: Presentation) -> Index? {
        let fonts = FontQuery.fonts(covering: scalar, points: grid.points, near: entries[0][0].face.font)
        guard let font = fonts.first(where: {
            CTFontGetSymbolicTraits($0).contains(.traitColorGlyphs) == (wanted == .emoji) && $0.glyph(scalar) != nil
        }) else { return nil }
        add(grid.matching(font))
        return .face(style: 0, position: entries[0].count - 1)
    }
}
