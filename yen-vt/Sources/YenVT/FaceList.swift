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

        init(_ face: TextFace, fallback: Bool) {
            self.face = face
            self.fallback = fallback
            colors = ColorGlyphs(face.font)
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
    }

    private let grid: PhysicalFont
    private var entries: [[Entry]]
    private var known: [Query: Index?] = [:]
    private var chosen: [String: Index?] = [:]

    init(_ grid: PhysicalFont) throws {
        self.grid = grid
        func traits(_ style: Int) -> (bold: Bool, italic: Bool) { (style & 1 != 0, style & 2 != 0) }
        let own = try PhysicalFont.roles.enumerated().map { style, role in
            let (bold, italic) = traits(style)
            let others = grid.styles.families.compactMap { FontQuery(family: $0, bold: bold, italic: italic).fonts().first }
            return try (grid.member(role).map { [TextFace(font: $0)] } ?? []) + others.map { font in
                let sized = CTFontCreateCopyWithAttributes(font, CTFontGetSize(grid.font), nil, nil)
                let varied = PhysicalFont.applying(grid.styles.variations[role], to: sized)
                return TextFace(font: grid.settings?.applying(to: varied) ?? varied)
            }
        }
        entries = grid.completed(own).map { $0.map { Entry($0, fallback: false) } }
        for style in 0..<4 {
            let (bold, italic) = traits(style)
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
            return run.units.map { ShapedGlyph(cell: $0.cell, glyph: $0.scalar, x: 0, y: 0) }
        }
        return TextShaper.shape(run, font: face(style, position).font)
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
        let style = grid.styles.disabled.contains(PhysicalFont.roles[style]) ? 0 : style
        let query = Query(scalar: scalar, style: style, presentation: presentation)
        if let hit = known[query] { return hit }
        let result = find(query)
        known[query] = .some(result)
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
