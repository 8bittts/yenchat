import CoreGraphics

/// The vertex layout must match Quad in the Metal library.
struct GlyphQuad {
    static let pattern: UInt8 = 3
    static let curl: UInt8 = 4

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

    func placed(at offset: Int) -> GlyphQuad {
        GlyphQuad(rect: rect &+ .init(0, Int32(offset), 0, 0), origin: origin, color: color)
    }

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
        var ink = 0...0

        func extent(at row: Int) -> ClosedRange<Int> {
            (row + ink.lowerBound)...(row + ink.upperBound)
        }

        func damage(at row: Int, height: Int, cursor: CursorPaint?) -> ClosedRange<Int> {
            let range = extent(at: row)
            guard let cursor, cursor.row == row,
                  cursor.rectangles.contains(where: { $0.maxY > CGFloat((row + 1) * height) }) else { return range }
            return range.lowerBound...max(range.upperBound, row + 1)
        }

        mutating func doubleUnderline(at column: Int, width: Int, font: PhysicalFont, color: RGB) {
            let x = column * font.width
            let thickness = font.underline.count
            // Ghostty's underline_double leaves the single stroke empty unless the padded canvas runs out.
            let limit = font.height + font.height / 4
            let y = min(font.underline.lowerBound, max(0, limit - 2 * thickness))
            let upper = max(0, y - thickness)
            let lower = y + thickness
            let end = min(limit, lower + thickness)
            glyphs.append((column, .fill(x, upper, width, thickness, color)))
            if lower < end {
                glyphs.append((column, .fill(x, lower, width, end - lower, color)))
            }
            if end > font.height { ink = ink.lowerBound...max(ink.upperBound, 1) }
        }

        mutating func segmented(_ strip: UnderlinePatterns.Strip, padding: Int, at column: Int,
                                width: Int, font: PhysicalFont, color: RGB) {
            let step = padding == 0 ? width : font.width
            for offset in stride(from: 0, to: width, by: step) {
                let x = column * font.width + offset - padding
                let rect = SIMD4<Int32>(Int32(x), Int32(strip.top), Int32(step + 2 * padding + strip.spill),
                                        Int32(strip.rows.count))
                let quad = GlyphQuad(rect: rect, origin: .init(0, Int32(strip.rows.lowerBound)),
                                     color: .init(color.r, color.g, color.b, GlyphQuad.pattern))
                glyphs.append((column, quad))
            }
            include(top: strip.top, rows: strip.rows.count, height: font.height)
        }

        mutating func curly(_ wave: CurlyUnderline, at column: Int, x: Int, height: Int, color: RGB) {
            let rows = wave.coverage.count / wave.pitch
            let rect = SIMD4<Int32>(Int32(x - wave.padding), Int32(wave.top), Int32(wave.pitch), Int32(rows))
            let quad = GlyphQuad(rect: rect, origin: .zero, color: .init(color.r, color.g, color.b, GlyphQuad.curl))
            glyphs.append((column, quad))
            include(top: wave.top, rows: rows, height: height)
        }

        private mutating func include(top: Int, rows: Int, height: Int) {
            let low = top < 0 ? -1 : 0
            let high = top + rows > height ? 1 : 0
            ink = min(ink.lowerBound, low)...max(ink.upperBound, high)
        }
    }
    let shapedRows: Int
    let frame: FrameModel
    let page: GlyphPage
    let patterns: UnderlinePatterns?
    let curl: CurlyUnderline?
    private let layout: [Row]
    private let cursor: CursorPaint?
    let rows: [Int]
    private let height: Int

    init(_ frame: FrameModel, page: GlyphPage, previous: GlyphLayout?) throws {
        guard frame.images.isEmpty, frame.preedit == nil, !frame.held else {
            throw VTError.host("Glyph pass requires a plain text frame")
        }
        try page.raster.validate(frame)
        self.frame = frame
        self.page = page
        let h = frame.cellHeight * page.scale
        height = h
        let prior = previous?.page === page ? previous : nil
        let old = prior?.frame
        let canReuse =
            old?.cellWidth == frame.cellWidth && old?.cellHeight == frame.cellHeight
            && old?.foreground == frame.foreground && old?.background == frame.background && old?.cols == frame.cols
        var positions = [[UInt64]: Int]()
        if canReuse, let old {
            for (index, line) in old.lines.enumerated() { positions[line.id] = index }
        }
        cursor = CursorPaint(frame, scale: CGFloat(page.scale), font: page.regularFont,
                             underlineTop: page.physical?.underline.lowerBound)
        var shaped = 0
        var built = [Row]()
        var patterns = prior?.patterns
        var curl = prior?.curl
        for (row, line) in frame.lines.enumerated() {
            // The viewport cursor breaks runs even when terminal visibility or blinking hides its paint.
            let split = GlyphRun.split(frame, row: row)
            if let prior, let index = positions[line.id],
               split == GlyphRun.split(prior.frame, row: index) {
                let before = prior.frame.lines[index]
                if before.selection == line.selection && Self.sameCells(before, line, full: frame.dirty == "full") {
                    built.append(prior.layout[index])
                    continue
                }
            }
            shaped += 1
            built.append(try Self.shape(frame, row, page, cursor: split, patterns: &patterns, curl: &curl))
        }
        self.patterns = patterns
        self.curl = curl
        shapedRows = shaped
        layout = built
        rows = frame.rowsToDraw(after: old) { [cursor] _, row in
            let now = built[row].damage(at: row, height: h, cursor: cursor)
            guard let prior else { return now }
            let then = prior.layout[row].damage(at: row, height: h, cursor: prior.cursor)
            return min(now.lowerBound, then.lowerBound)...max(now.upperBound, then.upperBound)
        }
    }

    private static func sameCells(_ lhs: RowModel, _ rhs: RowModel, full: Bool) -> Bool {
        if !full && lhs.revision == rhs.revision { return true }
        // Scrolling can refresh every revision. Canonically equivalent strings can shape differently.
        return lhs.cells.elementsEqual(rhs.cells) { a, b in
            a == b && a.text.utf8.elementsEqual(b.text.utf8)
        }
    }

    private static func shape(_ frame: FrameModel, _ row: Int, _ page: GlyphPage, cursor: Int?,
                              patterns: inout UnderlinePatterns?, curl: inout CurlyUnderline?) throws -> Row {
        let h = frame.cellHeight * page.scale
        let w = frame.cellWidth * page.scale
        var result = Row()
        let line = frame.lines[row]
        let substitutions = page.substitutions(line, cursor: cursor)
        let physical = page.physical
        let decorations: UInt16 = physical == nil ? 0 : (7 << 8) | StyleBit.strikethrough
        let supported = StyleBit.inverse | StyleBit.bold | StyleBit.italic | StyleBit.invisible | decorations
        for (col, cell) in line.cells.enumerated() where cell.wide != 2 {
            let underline = StyleBit.underline(cell.flags)
            guard cell.flags & ~supported == 0, underline <= 5 else {
                throw VTError.host("Unsupported decoration")
            }
            var fg = cell.foreground ?? frame.foreground
            var bg = cell.background ?? frame.background
            if (cell.flags & StyleBit.inverse != 0) != (line.selection?.contains(col) ?? false) { swap(&fg, &bg) }
            let width = cell.wide == 1 ? 2 * w : w
            if bg != frame.background {
                result.backgrounds.append(.fill(col * w, 0, width, h, bg))
            }
            if cell.flags & StyleBit.invisible != 0 { continue }
            if underline == 1, let rows = physical?.underline {
                result.glyphs.append((col, .fill(col * w, rows.lowerBound, width, rows.count, cell.underlineColor ?? fg)))
                if rows.upperBound > h { result.ink = result.ink.lowerBound...max(1, result.ink.upperBound) }
            } else if underline == 2, let physical {
                result.doubleUnderline(at: col, width: width, font: physical, color: cell.underlineColor ?? fg)
            } else if underline == 3, let physical {
                let wave = try curl ?? CurlyUnderline(physical)
                curl = wave
                result.curly(wave, at: col, x: col * w, height: h, color: cell.underlineColor ?? fg)
            } else if underline == 4 || underline == 5, let physical {
                let strips = try patterns ?? UnderlinePatterns(physical)
                patterns = strips
                result.segmented(underline == 4 ? strips.dots : strips.dashes, padding: strips.padding,
                                 at: col, width: width, font: physical, color: cell.underlineColor ?? fg)
            }
            if !cell.text.isEmpty && cell.text != " " {
                let tile = try page.tile(cell.text, flags: cell.flags, substitution: substitutions[col],
                                         wide: cell.wide == 1)
                let y = tile.dy
                let lo = min(result.ink.lowerBound, y < 0 ? (y - h + 1) / h : 0)
                let hi = max(result.ink.upperBound, (y + tile.height - 1) / h)
                result.ink = lo...hi
                result.glyphs.append((col, .glyph(tile, at: col * w, 0, color: fg)))
            }
            func strike(at x: Int) {
                guard cell.flags & StyleBit.strikethrough != 0, let rows = physical?.strike else { return }
                result.glyphs.append((col, .fill(x, rows.lowerBound, underline == 3 ? w : width, rows.count, fg)))
            }
            strike(at: col * w)
            // Ghostty paints the spacer tail after the lead cell's glyph and strike.
            if cell.wide == 1, underline == 3, let curl {
                result.curly(curl, at: col, x: (col + 1) * w, height: h, color: cell.underlineColor ?? fg)
                strike(at: (col + 1) * w)
            }
        }
        return result
    }

    private func appendCursor(_ cursor: CursorPaint, in band: Range<Int32>, to result: inout [GlyphQuad]) {
        for rect in cursor.rectangles {
            let fill = GlyphQuad.fill(Int(rect.minX), Int(rect.minY), Int(rect.width), Int(rect.height), cursor.color)
            if let part = fill.clipped(to: band) { result.append(part) }
        }
    }

    // Merge only consecutive paint operations, after clipping and cursor recoloring.
    private func appendInk(_ quad: GlyphQuad, to result: inout [GlyphQuad]) {
        if quad.color.w == GlyphQuad.pattern, let patterns, patterns.padding == 0,
           let prior = result.last, prior.color == quad.color, prior.origin == quad.origin,
           prior.rect.y == quad.rect.y, prior.rect.w == quad.rect.w {
            let spill = quad.rect.z % Int32(patterns.pitch)
            if prior.rect.x + prior.rect.z == quad.rect.x + spill {
                var rect = prior.rect
                rect.z += quad.rect.z - spill
                result[result.count - 1] = GlyphQuad(rect: rect, origin: quad.origin, color: quad.color)
                return
            }
        }
        result.append(quad)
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
            for row in first...last {
                for item in layout[row].backgrounds { result.append(item.placed(at: row * height)) }
            }
            if let cursor, cursor.block { appendCursor(cursor, in: band, to: &result) }
            // Neighboring ink must be clipped to avoid blending outside the band twice.
            for (row, line) in layout.enumerated() where line.extent(at: row).overlaps(first...last) {
                for (column, item) in line.glyphs {
                    guard var part = item.placed(at: row * height).clipped(to: band) else { continue }
                    if let cursor, cursor.block, row == cursor.row, column == cursor.column {
                        let bg = frame.background
                        part.color = .init(bg.r, bg.g, bg.b, part.color.w)
                    }
                    appendInk(part, to: &result)
                }
            }
            if let cursor, !cursor.block { appendCursor(cursor, in: band, to: &result) }
            index += 1
        }
        return result
    }
}
