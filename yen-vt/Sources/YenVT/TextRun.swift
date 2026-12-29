import CoreText
import Foundation

/// Neighboring cells that one face shapes together. It holds no color and no place in the row, so equal
/// text has an equal run.
struct TextRun: Equatable {
    struct Unit: Equatable {
        let scalar: UInt32
        private let offset: UInt32
        /// The column, counted from the start of the run.
        var cell: Int { Int(offset) }
        fileprivate var bits: UInt64 { UInt64(scalar) << 32 | UInt64(offset) }

        init(scalar: UInt32, cell: Int) {
            self.scalar = scalar
            offset = UInt32(cell)
        }
    }

    let face: FaceList.Index
    let units: [Unit]
    /// Whether the units alone decide the tiles: each cell is narrow and holds one character that is no symbol.
    var isPlain = false

    /// Equal runs have equal digests. A program that finds others with the same one only fills their bucket.
    var digest: UInt {
        var value = UInt(bitPattern: face.hashValue)
        for unit in units { value = (value ^ UInt(unit.bits)) &* 0x9E37_79B9_7F4A_7C15 }
        return value >> 32
    }
}

struct ShapedGlyph: Equatable {
    let cell: Int32
    /// A glyph of the run's face, or the character itself in a sprite run.
    let glyph: UInt32
    /// Whole pixels right of and above the cell's own origin.
    let x, y: Int32
}

/// Splits a row as RunIterator in the engine's font/shaper/run.zig.
struct RunSplitter {
    let row: RowModel
    let cursor: Int?
    let faces: FaceList

    static let placeholder: UInt32 = 0x10EEEE
    private static let space: UInt32 = 0x20

    func forEach(_ body: (_ start: Int, _ run: TextRun) -> Void) {
        // A copy, because the list learns new characters while the row is split.
        let known = faces.ascii
        row.cells.withUnsafeBufferPointer { cells in known.withUnsafeBufferPointer { split(cells, $0, body) } }
    }

    private func split(_ cells: UnsafeBufferPointer<CellModel>, _ known: UnsafeBufferPointer<FaceList.Index??>,
                       _ body: (_ start: Int, _ run: TextRun) -> Void) {
        let end = (cells.lastIndex { $0.content.scalar != 0 }).map { $0 + 1 } ?? 0
        // The columns where the selection changes.
        let edges = row.selection.map { ($0.lowerBound, $0.upperBound + 1) } ?? (-1, -1)
        var units = [TextRun.Unit]()
        units.reserveCapacity(end)
        var start = 0, open: FaceList.Index?, prior = CellText(""), isPlain = true
        func close() {
            if let face = open { body(start, TextRun(face: face, units: Array(units), isPlain: isPlain)) }
            open = nil
        }
        func enter(_ face: FaceList.Index, _ column: Int) {
            guard open != face else { return }
            close()
            open = face
            start = column
            isPlain = true
            units.removeAll(keepingCapacity: true)
        }
        var next = 0
        while next < end {
            let column = next
            next += 1
            let content = cells[column].content, flags = cells[column].flags, spacer = cells[column].wide > 1
            if open != nil, column == edges.0 || column == edges.1
                || !spacer && (!cells[column].hasInk(of: cells[start]) || breaks(prior, content, at: column, start: start)) {
                close()
            }
            prior = content
            if flags & StyleBit.invisible != 0 {
                close()
                continue
            }
            // A spacer belongs to the wide character before it.
            if spacer { continue }
            let style = Int(flags & 3)
            if let face = character(content, style: style, known) {
                enter(face, column)
                units.append(.init(scalar: content.scalar, cell: column - start))
                if content.scalar >= CellSymbols.first || cells[column].wide != 0 { isPlain = false }
                // A selection or a cursor can end the run after any cell.
                guard row.selection == nil, cursor == nil else { continue }
                next = follow(face, from: column, start: start, cells: cells, known, into: &units)
                prior = cells[next - 1].content
            } else {
                let (face, scalars) = cluster(cells[column].text.unicodeScalars.map(\.value), style: style)
                enter(face, column)
                units += scalars.map { .init(scalar: $0, cell: column - start) }
                if content.scalar != 0 { isPlain = false }
            }
        }
        close()
    }

    /// Takes the cells after `column` that continue the run with one ASCII character each, and returns the next one.
    private func follow(_ face: FaceList.Index, from column: Int, start: Int, cells: UnsafeBufferPointer<CellModel>,
                        _ known: UnsafeBufferPointer<FaceList.Index??>, into units: inout [TextRun.Unit]) -> Int {
        let style = Int(cells[start].flags & 3)
        var next = column + 1
        while next < cells.count {
            let content = cells[next].content
            guard content.scalar < 128, content.scalar != 0, !content.isCluster, cells[next].wide == 0,
                  cells[next].hasInk(of: cells[start]), !splitsLigature(cells[next - 1].content, content),
                  known[Int(content.scalar) << 2 | style] == face else { break }
            units.append(.init(scalar: content.scalar, cell: next - start))
            next += 1
        }
        return next
    }

    private func breaks(_ prior: CellText, _ text: CellText, at column: Int, start: Int) -> Bool {
        if splitsLigature(prior, text) { return true }
        guard let cursor, column == cursor || start == cursor && column == start + 1 else { return false }
        return !text.isCluster
    }

    /// The engine keeps the letters of fi, fl and st apart.
    private func splitsLigature(_ prior: CellText, _ text: CellText) -> Bool {
        switch prior.scalar {
        case 0x66: (text.scalar == 0x69 || text.scalar == 0x6C) && !prior.isCluster && !text.isCluster
        case 0x73: text.scalar == 0x74 && !prior.isCluster && !text.isCluster
        default: false
        }
    }

    /// The face of a cell with one character, or nil when the cell needs a closer look.
    private func character(_ text: CellText, style: Int, _ ascii: UnsafeBufferPointer<FaceList.Index??>) -> FaceList.Index? {
        if text.scalar < 128, text.scalar != 0, !text.isCluster, let known = ascii[Int(text.scalar) << 2 | style] { return known }
        guard text.scalar != 0, !text.isCluster, text.scalar < 0xFE00 || text.scalar > 0xFE0F,
              text.scalar != Self.placeholder else { return nil }
        return faces.index(text.scalar, style: style, presentation: nil)
    }

    private func cluster(_ scalars: [UInt32], style: Int) -> (FaceList.Index, [UInt32]) {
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
    /// The terminal has already put the text in its cells, so every character keeps the order of the cells.
    static var options: CFDictionary { [kCTTypesetterOptionForcedEmbeddingLevel: 0] as CFDictionary }

    /// Places glyphs as shape in the engine's font/shaper/coretext.zig.
    static func shape(_ run: TextRun, attributes: CFDictionary, options: CFDictionary) -> [ShapedGlyph] {
        // A character takes at most two units. CoreText reads them in place.
        withUnsafeTemporaryAllocation(of: UInt16.self, capacity: 2 * run.units.count) { units in
            withUnsafeTemporaryAllocation(of: Int32.self, capacity: 2 * run.units.count) { owners in
                var count = 0
                for unit in run.units {
                    let scalar = Unicode.Scalar(unit.scalar) ?? " ", isPair = scalar.value > 0xFFFF
                    units.initializeElement(at: count, to: isPair ? UTF16.leadSurrogate(scalar) : UInt16(scalar.value))
                    owners.initializeElement(at: count, to: Int32(unit.cell))
                    if isPair {
                        units.initializeElement(at: count + 1, to: UTF16.trailSurrogate(scalar))
                        owners.initializeElement(at: count + 1, to: Cells.trail)
                    }
                    count += isPair ? 2 : 1
                }
                return place(.init(rebasing: units[..<count]), .init(rebasing: owners[..<count]), attributes, options)
            }
        }
    }

    private static func place(_ units: UnsafeBufferPointer<UInt16>, _ owners: UnsafeBufferPointer<Int32>,
                              _ attributes: CFDictionary, _ options: CFDictionary) -> [ShapedGlyph] {
        guard let string = CFStringCreateWithCharactersNoCopy(nil, units.baseAddress, units.count, kCFAllocatorNull),
              let text = CFAttributedStringCreate(nil, string, attributes),
              let typesetter = CTTypesetterCreateWithAttributedStringAndOptions(text, options) else { return [] }
        let line = CTTypesetterCreateLine(typesetter, CFRange())
        var cells = Cells(owners: owners, count: CTLineGetGlyphCount(line)), reordered = false
        let runs = CTLineGetGlyphRuns(line)
        for index in 0..<CFArrayGetCount(runs) {
            let run = unsafeBitCast(CFArrayGetValueAtIndex(runs, index), to: CTRun.self)
            reordered = reordered || !CTRunGetStatus(run).isDisjoint(with: [.nonMonotonic, .rightToLeft])
            cells.append(run)
        }
        guard reordered else { return cells.glyphs }
        return cells.glyphs.enumerated().sorted { ($0.element.cell, $0.offset) < ($1.element.cell, $1.offset) }
            .map(\.element)
    }

    private struct Cells {
        /// The owner of the second half of a character that needs two units.
        static let trail: Int32 = -1

        /// The cell of each unit of the text.
        let owners: UnsafeBufferPointer<Int32>
        var glyphs = [ShapedGlyph]()
        private var cell = 0, origin: CGFloat = 0
        private var furthest = 0, width: CGFloat = 0

        init(owners: UnsafeBufferPointer<Int32>, count: Int) {
            self.owners = owners
            glyphs.reserveCapacity(count)
        }

        mutating func append(_ run: CTRun) {
            Self.read(run, CTRunGetGlyphsPtr, CTRunGetGlyphs) { ids in
                Self.read(run, CTRunGetStringIndicesPtr, CTRunGetStringIndices) { indices in
                    Self.read(run, CTRunGetPositionsPtr, CTRunGetPositions) { positions in
                        Self.read(run, CTRunGetAdvancesPtr, CTRunGetAdvances) { advances in
                            append(ids, indices, positions, advances)
                        }
                    }
                }
            }
        }

        /// The values that the run holds, or a copy when it has no plain array of them.
        private static func read<T>(_ run: CTRun, _ held: (CTRun) -> UnsafePointer<T>?,
                                    _ copy: (CTRun, CFRange, UnsafeMutablePointer<T>) -> Void,
                                    _ body: (UnsafeBufferPointer<T>) -> Void) {
            let count = CTRunGetGlyphCount(run)
            if let held = held(run) { return body(UnsafeBufferPointer(start: held, count: count)) }
            withUnsafeTemporaryAllocation(of: T.self, capacity: count) { buffer in
                if let start = buffer.baseAddress, count > 0 { copy(run, CFRange(), start) }
                body(UnsafeBufferPointer(buffer))
            }
        }

        private mutating func append(_ ids: UnsafeBufferPointer<CGGlyph>, _ indices: UnsafeBufferPointer<CFIndex>,
                                     _ positions: UnsafeBufferPointer<CGPoint>, _ advances: UnsafeBufferPointer<CGSize>) {
            for i in 0..<ids.count {
                let known = owners[indices[i]], owner = known == Self.trail ? cell : Int(known)
                // Only the first character of a later cell moves the origin. Any other glyph is part of a
                // ligature or a mark, and stays relative to the cell before it.
                if owner != cell, owner > furthest, startsCell(indices[i], owner) {
                    cell = owner
                    origin = width
                }
                glyphs.append(ShapedGlyph(cell: Int32(cell), glyph: UInt32(ids[i]), x: pixels(positions[i].x - origin),
                                          y: pixels(positions[i].y)))
                width += advances[i].width
                furthest = max(furthest, owner)
            }
        }

        /// A broken font can place a glyph further away than a coordinate can say.
        private func pixels(_ offset: CGFloat) -> Int32 { Int32(min(max(offset.rounded(), -65536), 65536)) }

        private func startsCell(_ index: Int, _ owner: Int) -> Bool {
            var before = index - 1
            while before >= 0, owners[before] == Self.trail { before -= 1 }
            return before < 0 || owners[before] != owner
        }
    }
}
