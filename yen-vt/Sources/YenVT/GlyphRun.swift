import CoreText
import Foundation

enum GlyphRun {
    private static func eligible(_ cell: CellModel) -> Bool {
        cell.wide == 0 && cell.flags & StyleBit.invisible == 0 &&
            cell.text.utf8.count == 1 && (33...126).contains(cell.text.utf8.first ?? 0)
    }

    // The engine's font/shaper/run.zig keeps these letters apart.
    private static let splitLigatures: Set = ["fi", "fl", "st"]

    static func split(_ frame: FrameModel, row: Int) -> Int? {
        guard let cursor = frame.cursor, cursor.y == row else { return nil }
        let cells = frame.lines[row].cells
        // The engine keeps a cluster in its run, and no run reaches the blanks at the end of a row.
        guard cells.indices.contains(cursor.x), cells[cursor.x].text.unicodeScalars.count < 2,
              cells[cursor.x...].contains(where: { !$0.text.isEmpty }) else { return nil }
        return cursor.x
    }

    static func substitutions(_ row: RowModel, cursor: Int?,
                              shape: (String, UInt16) -> [CGGlyph]) -> [Int: CGGlyph] {
        var result = [Int: CGGlyph]()
        var start = 0
        while start < row.cells.count {
            let first = row.cells[start]
            var end = start
            while end < row.cells.count, end != cursor {
                let cell = row.cells[end]
                guard eligible(cell),
                      cell.flags == first.flags, cell.foreground == first.foreground,
                      cell.underlineColor == first.underlineColor,
                      end == start || !splitLigatures.contains(row.cells[end - 1].text + cell.text),
                      row.selection?.contains(start) == row.selection?.contains(end) else { break }
                end += 1
            }
            if end - start > 1 {
                let text = row.cells[start..<end].map(\.text).joined()
                let glyphs = shape(text, first.flags)
                if glyphs.count == end - start {
                    for (i, glyph) in glyphs.enumerated() where glyph != 0 { result[start + i] = glyph }
                }
            }
            start = max(start + 1, end)
        }
        return result
    }

    static func aligned(indices: [CFIndex], positions: [CGPoint], advance: CGFloat) -> Bool {
        indices.elementsEqual(positions.indices) && advance > 0 && positions.enumerated().allSatisfy { i, p in
            p.y == 0 && abs(p.x - CGFloat(i) * advance) < 0.001
        }
    }

    // Only one-to-one substitutions fit the atlas's per-column paint and cursor model.
    static func shape(_ text: String, font: CTFont) -> [CGGlyph] {
        guard !text.isEmpty else { return [] }
        let chars = Array(text.utf16)
        let n = chars.count
        var plain = [CGGlyph](repeating: 0, count: n)
        guard CTFontGetGlyphsForCharacters(font, chars, &plain, n) else { return [] }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font]))
        let runs = CTLineGetGlyphRuns(line) as! [CTRun]
        guard runs.count == 1, let run = runs.first, CTRunGetGlyphCount(run) == n,
              let face = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName],
              CFEqual(face as! CTFont, font) else { return [] }
        var glyphs = plain
        CTRunGetGlyphs(run, CFRange(), &glyphs)
        guard glyphs != plain, !glyphs.contains(0) else { return [] }
        let colors = ColorGlyphs(font)
        guard !glyphs.contains(where: colors.contains) else { return [] }
        var indices = [CFIndex](repeating: 0, count: n)
        var positions = [CGPoint](repeating: .zero, count: n)
        CTRunGetStringIndices(run, CFRange(), &indices)
        CTRunGetPositions(run, CFRange(), &positions)
        let advance = CTFontGetAdvancesForGlyphs(font, .horizontal, plain, nil, 1)
        guard aligned(indices: indices, positions: positions, advance: advance) else { return [] }
        for i in glyphs.indices where glyphs[i] == plain[i] { glyphs[i] = 0 }
        return glyphs
    }
}
