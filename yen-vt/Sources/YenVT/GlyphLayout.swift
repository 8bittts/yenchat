import CoreGraphics

/// The vertex layout must match Quad in the Metal library.
struct GlyphQuad {
    static func fill(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ color: RGB) -> Self {
        Self(
            rect: .init(Int32(x), Int32(y), Int32(w), Int32(h)), origin: .zero,
            color: .init(color.r, color.g, color.b, 2))
    }

    static func glyph(_ tile: GlyphTile, at x: Int, _ y: Int, color: RGB) -> Self {
        Self(
            rect: .init(Int32(x + tile.dx), Int32(y + tile.dy), Int32(tile.width), Int32(tile.height)),
            origin: .init(Int32(tile.x), Int32(tile.y)),
            color: .init(color.r, color.g, color.b, tile.intrinsicColor ? 1 : 0))
    }

    let rect: SIMD4<Int32>
    let origin: SIMD2<Int32>
    var color: SIMD4<UInt8>

    func clipped(to band: Range<Int32>) -> GlyphQuad? {
        let top = max(rect.y, band.lowerBound)
        let end = min(rect.y + rect.w, band.upperBound)
        guard top < end else { return nil }
        return GlyphQuad(
            rect: .init(rect.x, top, rect.z, end - top),
            origin: .init(origin.x, origin.y + (top - rect.y)), color: color)
    }
}

struct GlyphLayout {
    struct Row {
        var backgrounds = [GlyphQuad]()
        var glyphs = [(column: Int, quad: GlyphQuad)]()
        var ink: ClosedRange<Int>
    }
    let shapedRows: Int
    let frame: FrameModel
    let page: GlyphPage
    private let layout: [Row]
    private let cursor: CursorPaint?
    let rows: [Int]
    private let height: Int

    init(_ frame: FrameModel, page: GlyphPage, previous: GlyphLayout?) throws {
        guard frame.images.isEmpty, frame.preedit == nil, !frame.held else {
            throw VTError.host("Glyph pass requires a plain text frame")
        }
        self.frame = frame
        self.page = page
        let h = frame.cellHeight * page.scale
        height = h
        let prior = previous?.page === page ? previous : nil
        let old = prior?.frame
        let canReuse =
            frame.dirty != "full" && old?.cellWidth == frame.cellWidth && old?.cellHeight == frame.cellHeight
            && old?.foreground == frame.foreground && old?.background == frame.background && old?.cols == frame.cols
        var shaped = 0
        var built = [Row]()
        for (row, line) in frame.lines.enumerated() {
            if canReuse, let prior, prior.layout.indices.contains(row) {
                let before = prior.frame.lines[row]
                if before.id == line.id && before.revision == line.revision && before.selection == line.selection {
                    built.append(prior.layout[row])
                    continue
                }
            }
            shaped += 1
            built.append(try Self.shape(frame, row, page))
        }
        cursor = CursorPaint(frame, scale: CGFloat(page.scale), font: page.regularFont)
        shapedRows = shaped
        layout = built
        rows = frame.rowsToDraw(after: old) { _, row in
            let now = built[row].ink
            guard let prior else { return now }
            let then = prior.layout[row].ink
            return min(now.lowerBound, then.lowerBound)...max(now.upperBound, then.upperBound)
        }
    }

    private static func shape(_ frame: FrameModel, _ row: Int, _ page: GlyphPage) throws -> Row {
        let h = frame.cellHeight * page.scale
        let w = frame.cellWidth * page.scale
        var result = Row(ink: row...row)
        let line = frame.lines[row]
        for (col, cell) in line.cells.enumerated() where cell.wide != 2 {
            guard cell.flags & ~(StyleBit.inverse | StyleBit.bold | StyleBit.italic | StyleBit.invisible) == 0 else {
                throw VTError.host("Unsupported decoration")
            }
            var fg = cell.foreground ?? frame.foreground
            var bg = cell.background ?? frame.background
            if (cell.flags & StyleBit.inverse != 0) != (line.selection?.contains(col) ?? false) { swap(&fg, &bg) }
            if bg != frame.background {
                result.backgrounds.append(.fill(col * w, row * h, cell.wide == 1 ? 2 * w : w, h, bg))
            }
            if cell.flags & StyleBit.invisible != 0 || cell.text.isEmpty || cell.text == " " { continue }
            let tile = try page.tile(cell.text, flags: cell.flags)
            let y = row * h + tile.dy
            let lo = min(result.ink.lowerBound, max(0, y) / h)
            let hi = max(result.ink.upperBound, (y + tile.height - 1) / h)
            result.ink = lo...hi
            result.glyphs.append((col, .glyph(tile, at: col * w, row * h, color: fg)))
        }
        return result
    }

    private func appendCursor(_ cursor: CursorPaint, to result: inout [GlyphQuad]) {
        for rect in cursor.rectangles {
            result.append(.fill(Int(rect.minX), Int(rect.minY), Int(rect.width), Int(rect.height), cursor.color))
        }
    }

    func batches() -> [GlyphQuad] {
        var result = [GlyphQuad]()
        var index = 0
        while index < rows.count {
            let first = rows[index]
            while index + 1 < rows.count && rows[index + 1] == rows[index] + 1 { index += 1 }
            let last = rows[index]
            let band = Int32(first * height)..<Int32((last + 1) * height)
            result.append(
                .fill(0, first * height, frame.cols * frame.cellWidth * page.scale, band.count, frame.background))
            for line in layout[first...last] { result.append(contentsOf: line.backgrounds) }
            let active = cursor.flatMap { (first...last).contains($0.row) ? $0 : nil }
            if let active, active.block { appendCursor(active, to: &result) }
            // Neighboring ink must be clipped to avoid blending outside the band twice.
            for (row, line) in layout.enumerated() where line.ink.overlaps(first...last) {
                for (column, item) in line.glyphs {
                    guard var part = item.clipped(to: band) else { continue }
                    if let cursor, cursor.block, row == cursor.row, column == cursor.column {
                        let bg = frame.background
                        part.color = .init(bg.r, bg.g, bg.b, part.color.w)
                    }
                    result.append(part)
                }
            }
            if let active, !active.block { appendCursor(active, to: &result) }
            index += 1
        }
        return result
    }
}
