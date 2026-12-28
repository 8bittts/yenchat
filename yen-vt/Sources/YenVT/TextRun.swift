import CoreText
import Foundation

/// Neighboring cells that one face shapes together. It holds no color and no place in the row, so equal
/// text has an equal run.
struct TextRun: Hashable {
    struct Unit: Hashable {
        let scalar: UInt32
        let cell: Int
    }

    let face: FaceList.Index
    fileprivate(set) var units = [Unit]()
}

struct ShapedGlyph: Equatable {
    let cell: Int
    /// A glyph of the run's face, or the character itself in a sprite run.
    let glyph: UInt32
    /// Whole pixels right of and above the cell's own origin.
    let x, y: Int
}

/// Splits a row as RunIterator in the engine's font/shaper/run.zig.
struct RunSplitter {
    let row: RowModel
    let cursor: Int?
    let faces: FaceList

    static let placeholder: UInt32 = 0x10EEEE
    private static let space: UInt32 = 0x20
    private static let splitLigatures: Set = ["fi", "fl", "st"]

    func runs() -> [(start: Int, run: TextRun)] {
        let cells = row.cells
        let end = (cells.lastIndex { !$0.text.isEmpty }).map { $0 + 1 } ?? 0
        var result = [(start: Int, run: TextRun)]()
        var open = false
        for column in 0..<end {
            let cell = cells[column]
            if let last = result.last, open, breaks(at: column, start: last.start) { open = false }
            if cell.flags & StyleBit.invisible != 0 {
                open = false
                continue
            }
            // A spacer belongs to the wide character before it.
            if cell.wide > 1 { continue }
            let (face, scalars) = content(of: cell)
            if !open || result[result.count - 1].run.face != face {
                result.append((column, TextRun(face: face)))
                open = true
            }
            let offset = column - result[result.count - 1].start
            result[result.count - 1].run.units += scalars.map { .init(scalar: $0, cell: offset) }
        }
        return result
    }

    private func breaks(at column: Int, start: Int) -> Bool {
        if let selection = row.selection, selection.contains(column) != selection.contains(column - 1) { return true }
        let cell = row.cells[column], first = row.cells[start], prior = row.cells[column - 1]
        if cell.wide > 1 { return false }
        // The background is painted under the glyph, so it does not end a run.
        if cell.flags != first.flags || cell.foreground != first.foreground
            || cell.underlineColor != first.underlineColor { return true }
        if Self.splitLigatures.contains(prior.text + cell.text) { return true }
        guard let cursor, cell.text.unicodeScalars.count < 2 else { return false }
        return column == cursor || start == cursor && column == start + 1
    }

    private func content(of cell: CellModel) -> (FaceList.Index, [UInt32]) {
        let style = Int(cell.flags & 3)
        let scalars = cell.text.unicodeScalars.map(\.value)
        guard let first = scalars.first, first != Self.placeholder else {
            return (faces.index(Self.space, style: style, presentation: nil) ?? .face(style: 0, position: 0),
                    [Self.space])
        }
        let presentation = Self.presentation(scalars)
        if let face = face(for: scalars, style: style, presentation) {
            return (face, scalars.filter { $0 != 0xFE0E && $0 != 0xFE0F })
        }
        for scalar in [0xFFFD, Self.space] {
            if let face = faces.index(scalar, style: style, presentation: presentation) { return (face, [scalar]) }
        }
        return (.face(style: 0, position: 0), [Self.space])
    }

    private static func presentation(_ scalars: [UInt32]) -> FaceList.Presentation? {
        guard scalars.count > 1 else { return nil }
        switch scalars[1] {
        case 0xFE0E: return .text
        // UTS 51 section 2.4: a skin tone asks for the color form of its base.
        case 0xFE0F, 0x1F3FB...0x1F3FF: return .emoji
        default: return nil
        }
    }

    /// One face for the whole cluster, or nil.
    private func face(for scalars: [UInt32], style: Int, _ presentation: FaceList.Presentation?) -> FaceList.Index? {
        let base = scalars[0]
        guard let primary = faces.index(base, style: style, presentation: presentation) else { return nil }
        guard scalars.count > 1 else { return primary }
        let marks = scalars.dropFirst().filter { $0 != 0xFE0E && $0 != 0xFE0F && $0 != 0x200D }
        func holdsAll(_ face: FaceList.Index) -> Bool {
            faces.covers(face, base, presentation) && marks.allSatisfy { faces.covers(face, $0, nil) }
        }
        if holdsAll(primary) { return primary }
        // The search for a mark can add a face, so it must not run before the ones ahead of it have failed.
        for mark in marks {
            guard let face = faces.index(mark, style: style, presentation: nil) else { return nil }
            if holdsAll(face) { return face }
        }
        // A skin tone only prefers color. A selector requires it.
        guard presentation == .emoji, scalars[1] != 0xFE0F else { return nil }
        return self.face(for: scalars, style: style, nil)
    }
}

enum TextShaper {
    /// Places glyphs as shape in the engine's font/shaper/coretext.zig.
    static func shape(_ run: TextRun, font: CTFont) -> [ShapedGlyph] {
        var units = [UInt16](), owners = [TextRun.Unit?]()
        for unit in run.units {
            let code = Array(String(Unicode.Scalar(unit.scalar) ?? " ").utf16)
            units += code
            owners += [unit] + [TextRun.Unit?](repeating: nil, count: code.count - 1)
        }
        // The terminal has already put the text in its cells, so every character keeps the order of the cells.
        let text = NSAttributedString(string: String(decoding: units, as: UTF16.self),
                                      attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        let options = [kCTTypesetterOptionForcedEmbeddingLevel: 0] as CFDictionary
        guard let typesetter = CTTypesetterCreateWithAttributedStringAndOptions(text, options) else { return [] }
        let line = CTTypesetterCreateLine(typesetter, CFRange())
        var cells = Cells(owners: owners), reordered = false
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            reordered = reordered || !CTRunGetStatus(run).isDisjoint(with: [.nonMonotonic, .rightToLeft])
            cells.append(run)
        }
        guard reordered else { return cells.glyphs }
        return cells.glyphs.enumerated().sorted { ($0.element.cell, $0.offset) < ($1.element.cell, $1.offset) }
            .map(\.element)
    }

    private struct Cells {
        let owners: [TextRun.Unit?]
        var glyphs = [ShapedGlyph]()
        private var cell = 0, origin: CGFloat = 0
        private var furthest = 0, width: CGFloat = 0

        init(owners: [TextRun.Unit?]) { self.owners = owners }

        mutating func append(_ run: CTRun) {
            let count = CTRunGetGlyphCount(run)
            var ids = [CGGlyph](repeating: 0, count: count), indices = [CFIndex](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            var advances = [CGSize](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(), &ids)
            CTRunGetStringIndices(run, CFRange(), &indices)
            CTRunGetPositions(run, CFRange(), &positions)
            CTRunGetAdvances(run, CFRange(), &advances)
            for i in 0..<count {
                let owner = owners[indices[i]]?.cell ?? cell
                // Only the first character of a later cell moves the origin. Any other glyph is part of a
                // ligature or a mark, and stays relative to the cell before it.
                if owner != cell, owner > furthest, startsCell(indices[i], owner) {
                    cell = owner
                    origin = width
                }
                glyphs.append(ShapedGlyph(cell: cell, glyph: UInt32(ids[i]), x: pixels(positions[i].x - origin),
                                          y: pixels(positions[i].y)))
                width += advances[i].width
                furthest = max(furthest, owner)
            }
        }

        /// A broken font can place a glyph further away than a coordinate can say.
        private func pixels(_ offset: CGFloat) -> Int { Int(min(max(offset.rounded(), -65536), 65536)) }

        private func startsCell(_ index: Int, _ owner: Int) -> Bool {
            owners[..<index].last { $0 != nil }.map { $0?.cell != owner } ?? true
        }
    }
}
