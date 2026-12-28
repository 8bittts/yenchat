import CoreGraphics

/// The vertex layout must match Quad in the Metal library.
struct GlyphQuad {
    static let pattern: UInt8 = 3
    static let curl: UInt8 = 4

    /// An image of the frame, whose number is in `origin`.
    static let image: UInt8 = 6

    /// Replaces what was there. Every other quad covers it.
    static let backdrop: UInt8 = 5

    static func backdrop(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ color: RGB, alpha: UInt8) -> Self {
        Self(rect: .init(Int32(x), Int32(y), Int32(w), Int32(h)), origin: .zero,
             color: .init(color.r, color.g, color.b, backdrop), opacity: alpha)
    }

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

    var rect: SIMD4<Int32>
    var origin: SIMD2<Int32>
    var color: SIMD4<UInt8>
    var opacity: UInt8 = 255
    /// The background under text, which weighs its coverage in a corrected linear blend.
    var paper = RGB(0, 0, 0)

    func placed(at offset: Int) -> GlyphQuad {
        var quad = self
        quad.rect.y += Int32(offset)
        return quad
    }

    mutating func contrast(with paper: RGB, by paint: PaintSettings) {
        let ink = paint.contrasted(RGB(color.x, color.y, color.z), alpha: opacity, over: paper)
        color = .init(ink.color.r, ink.color.g, ink.color.b, color.w)
        opacity = ink.alpha
    }

    func clipped(to band: Range<Int32>) -> GlyphQuad? {
        let top = max(rect.y, band.lowerBound)
        let end = min(rect.y + rect.w, band.upperBound)
        guard top < end else { return nil }
        var quad = self
        quad.rect = .init(rect.x, top, rect.z, end - top)
        quad.origin.y += top - rect.y
        return quad
    }
}

/// Where an image goes and which part of it, in pixels.
struct ImagePlace {
    let target: SIMD4<Float>
    let source: SIMD4<Float>

    init(_ p: ImagePlacementModel, in frame: FrameModel, scale: Int) {
        func pixels(_ values: Int...) -> SIMD4<Float> { SIMD4(values.map { Float($0) }) }
        target = pixels((Int(p.column) * frame.cellWidth + Int(p.offsetX)) * scale,
                        (Int(p.row) * frame.cellHeight + Int(p.offsetY)) * scale,
                        Int(p.pixelWidth) * scale, Int(p.pixelHeight) * scale)
        source = pixels(Int(p.sourceX), Int(p.sourceY), Int(p.sourceWidth), Int(p.sourceHeight))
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
            guard let cursor, cursor.row == row else { return range }
            let above = cursor.rectangles.contains { $0.minY < CGFloat(row * height) }
            let below = cursor.rectangles.contains { $0.maxY > CGFloat((row + 1) * height) }
            return min(range.lowerBound, above ? row - 1 : row)...max(range.upperBound, below ? row + 1 : row)
        }

        /// A line that can leave its cell.
        mutating func line(_ rows: Range<Int>, at column: Int, x: Int, cells: Int = 1, font: PhysicalFont, color: RGB) {
            glyphs.append((column, .fill(x, rows.lowerBound, cells * font.width, rows.count, color)))
            ink = min(ink.lowerBound, rows.lowerBound < 0 ? -1 : 0)...max(ink.upperBound, rows.upperBound > font.height ? 1 : 0)
        }

        mutating func doubleUnderline(at column: Int, x: Int, font: PhysicalFont, color: RGB) {
            let width = font.width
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

        mutating func text(_ tiles: GlyphPage.Glyphs, at column: Int, x: Int, height h: Int, color: RGB) {
            for tile in tiles { text(tile, at: column, x: x, height: h, color: color) }
        }

        mutating func text(_ tile: GlyphTile, at column: Int, x: Int, height h: Int, color: RGB) {
            let y = tile.dy
            let lo = min(ink.lowerBound, y < 0 ? (y - h + 1) / h : 0)
            let hi = max(ink.upperBound, (y + tile.height - 1) / h)
            ink = lo...hi
            glyphs.append((column, .glyph(tile, at: x, 0, color: color)))
        }

        mutating func compose(_ composed: ComposedText, in frame: FrameModel, page: GlyphPage) throws {
            let w = frame.cellWidth * page.scale, h = frame.cellHeight * page.scale
            for cell in composed.cells {
                let x = cell.column * w
                if cell.text != " " {
                    text(try page.glyphs(cell.text, flags: 0, wide: cell.wide), at: cell.column, x: x, height: h,
                         color: frame.foreground)
                }
                guard let font = page.physical else { continue }
                line(font.underline, at: cell.column, x: x, cells: cell.wide ? 2 : 1, font: font, color: frame.foreground)
            }
        }

        mutating func segmented(_ strip: UnderlinePatterns.Strip, in patterns: UnderlinePatterns,
                                at column: Int, x: Int, height: Int, color: RGB) {
            let rect = SIMD4<Int32>(Int32(x - patterns.padding), Int32(strip.top),
                                    Int32(patterns.pitch + strip.spill), Int32(strip.rows.count))
            let quad = GlyphQuad(rect: rect, origin: .init(0, Int32(strip.rows.lowerBound)),
                                 color: .init(color.r, color.g, color.b, GlyphQuad.pattern))
            glyphs.append((column, quad))
            include(top: strip.top, rows: strip.rows.count, height: height)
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
    let cursor: CursorPaint?
    private let composed: ComposedText?
    let rows: [Int]
    private let height: Int

    init(_ frame: FrameModel, page: GlyphPage, previous: GlyphLayout?) throws {
        guard !frame.held else { throw VTError.host("Glyph pass requires a live frame") }
        try page.raster.validate(frame)
        self.frame = frame
        self.page = page
        let h = frame.cellHeight * page.scale
        height = h
        let prior = previous?.page === page ? previous : nil
        let old = prior?.frame
        let canReuse =
            old?.cellWidth == frame.cellWidth && old?.cellHeight == frame.cellHeight
            && old?.paint == frame.paint && old?.foreground == frame.foreground && old?.background == frame.background && old?.cols == frame.cols
        var positions = [[UInt64]: Int]()
        if canReuse, let old {
            for (index, line) in old.lines.enumerated() { positions[line.id] = index }
        }
        cursor = CursorPaint(frame, scale: CGFloat(page.scale), font: page.regularFont,
                             physical: page.physical)
        let composed = ComposedText(frame)
        self.composed = composed
        var shaped = 0
        var built = [Row]()
        var patterns = prior?.patterns
        var curl = prior?.curl
        for (row, line) in frame.lines.enumerated() {
            // The viewport cursor breaks runs even when terminal visibility or blinking hides its paint.
            let split = GlyphRun.split(frame, row: row)
            if let prior, let index = positions[line.id], composed?.row != row, prior.composed?.row != index,
               split == GlyphRun.split(prior.frame, row: index) {
                let before = prior.frame.lines[index]
                let samePaint = line.selection == nil || prior.frame.selectionColors == frame.selectionColors
                if samePaint, before.selection == line.selection,
                   before.highlights == line.highlights, Self.sameCells(before, line, full: frame.dirty == "full") {
                    built.append(prior.layout[index])
                    continue
                }
            }
            shaped += 1
            built.append(try Self.shape(frame, row, page, cursor: split, composed: composed?.row == row ? composed : nil,
                                        patterns: &patterns, curl: &curl))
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

    private static func shape(_ frame: FrameModel, _ row: Int, _ page: GlyphPage, cursor: Int?, composed: ComposedText?,
                              patterns: inout UnderlinePatterns?, curl: inout CurlyUnderline?) throws -> Row {
        let h = frame.cellHeight * page.scale
        let w = frame.cellWidth * page.scale
        var result = Row()
        let line = frame.lines[row]
        let shaped = page.substitutions(line, cursor: cursor)
        var run = 0, glyph = 0
        result.glyphs.reserveCapacity(shaped.runs.reduce(0) { $0 + $1.shaped.glyphs.count })
        let physical = page.physical
        // The reference keeps text steady under SGR 5. Only the cursor blinks.
        let decorations: UInt16 = physical == nil ? 0
            : (7 << 8) | StyleBit.strikethrough | StyleBit.overline | StyleBit.blink | StyleBit.faint
        let supported = StyleBit.inverse | StyleBit.bold | StyleBit.italic | StyleBit.invisible | decorations
        for (col, cell) in line.cells.enumerated() where composed?.columns.contains(col) != true {
            let underline = StyleBit.underline(cell.flags)
            guard cell.flags & ~supported == 0, underline <= 5 else {
                throw VTError.host("Unsupported decoration")
            }
            // A late presentation selector can give the spacer its own background and decorations.
            let tail = cell.wide == 2
            let owner = cell.leadingColumn(col)
            let x = col * w
            let mark = line.mark(owner)
            let (fg, bg) = cell.colors(in: frame, mark: mark)
            let cover = frame.paint.alpha(of: cell, mark: mark)
            // A later frame can place an image behind this cached row, even under a cell matching the backdrop.
            if cover > 0 {
                var fill = GlyphQuad.fill(x, 0, w, h, bg)
                fill.opacity = cover
                result.backgrounds.append(fill)
            }
            if cell.flags & StyleBit.invisible != 0 { continue }
            let firstInk = result.glyphs.count
            let paper = frame.paint.paper(bg, alpha: cover, over: frame.background)
            let color = cell.underlineColor ?? fg
            if underline == 1, let physical {
                result.line(physical.underline, at: owner, x: x, font: physical, color: color)
            } else if underline == 2, let physical {
                result.doubleUnderline(at: owner, x: x, font: physical, color: color)
            } else if underline == 3, let physical {
                let wave = try curl ?? CurlyUnderline(physical)
                curl = wave
                result.curly(wave, at: owner, x: x, height: h, color: color)
            } else if underline == 4 || underline == 5, let physical {
                let strips = try patterns ?? UnderlinePatterns(physical)
                patterns = strips
                result.segmented(underline == 4 ? strips.dots : strips.dashes, in: strips,
                                 at: owner, x: x, height: h, color: color)
            }
            if cell.flags & StyleBit.overline != 0, let physical {
                result.line(physical.overline, at: owner, x: x, font: physical, color: fg)
            }
            let text = result.glyphs.count
            // The library places the parts of an image that placeholder cells ask for.
            let placeholder = cell.text.unicodeScalars.first == "\u{10EEEE}"
            if !tail && !placeholder && !cell.text.isEmpty && cell.text != " " {
                if shaped.decided[col] {
                    while run < shaped.runs.count {
                        guard glyph < shaped.runs[run].shaped.glyphs.count else {
                            (run, glyph) = (run + 1, 0)
                            continue
                        }
                        let column = shaped.column(glyph, of: shaped.runs[run])
                        if column > col { break }
                        if column == col {
                            result.text(try page.tile(glyph, of: shaped.runs[run], in: shaped), at: col, x: x, height: h, color: fg)
                        }
                        glyph += 1
                    }
                } else {
                    result.text(try page.glyphs(cell.text, flags: cell.flags, wide: cell.wide == 1), at: col, x: x,
                                height: h, color: fg)
                }
            }
            let drawn = PaintSettings.isDrawn(cell.text) ? text..<result.glyphs.count : text..<text
            if cell.flags & StyleBit.strikethrough != 0, let physical {
                result.line(physical.strike, at: owner, x: x, font: physical, color: fg)
            }
            let alpha = cell.flags & StyleBit.faint != 0 ? frame.paint.faintAlpha : 255
            for index in firstInk..<result.glyphs.count where result.glyphs[index].quad.color.w != 1 {
                result.glyphs[index].quad.opacity = alpha
                result.glyphs[index].quad.paper = paper
                if !drawn.contains(index) { result.glyphs[index].quad.contrast(with: paper, by: frame.paint) }
            }
        }
        if let composed {
            let first = result.glyphs.count
            let paper = frame.paint.paper(frame.background, alpha: 0, over: frame.background)
            try result.compose(composed, in: frame, page: page)
            for index in first..<result.glyphs.count where result.glyphs[index].quad.color.w != 1 {
                result.glyphs[index].quad.paper = paper
                result.glyphs[index].quad.contrast(with: paper, by: frame.paint)
            }
        }
        return result
    }

    private func appendCursor(_ cursor: CursorPaint, in band: Range<Int32>, to result: inout [GlyphQuad]) {
        for rect in cursor.rectangles {
            var fill = GlyphQuad.fill(Int(rect.minX), Int(rect.minY), Int(rect.width), Int(rect.height), cursor.color)
            fill.opacity = cursor.alpha
            if let part = fill.clipped(to: band) { result.append(part) }
        }
    }

    // Merge only consecutive paint operations, after clipping and cursor recoloring.
    private func appendInk(_ quad: GlyphQuad, to result: inout [GlyphQuad]) {
        if quad.color.w == GlyphQuad.pattern, let patterns, patterns.padding == 0,
           let prior = result.last, prior.color == quad.color, prior.opacity == quad.opacity,
           prior.origin == quad.origin, prior.paper == quad.paper,
           prior.rect.y == quad.rect.y, prior.rect.w == quad.rect.w {
            let spill = quad.rect.z % Int32(patterns.pitch)
            // A faint dash blends twice where the right cap overlaps the next cell.
            if (spill == 0 || quad.opacity == 255) && prior.rect.x + prior.rect.z == quad.rect.x + spill {
                result[result.count - 1].rect.z += quad.rect.z - spill
                return
            }
        }
        result.append(quad)
    }

    private var width: Int { frame.cols * frame.cellWidth * page.scale }

    // The first and the last row and column own the padding next to them.
    private func edge(above row: Int) -> Int { row == 0 ? -frame.margins.top : row * height }
    private func edge(below row: Int) -> Int { (row + 1) * height + (row == frame.rows - 1 ? frame.margins.bottom : 0) }
    private func edge(right x: Int) -> Int { x == width ? width + frame.margins.right : x }

    private func extended(_ fill: GlyphQuad, row: Int) -> GlyphQuad {
        let placed = fill.placed(at: row * height)
        guard frame.paint.padding != .background else { return placed }
        let vertical = frame.paint.extends(frame.lines[row], over: frame.background)
        let left = fill.rect.x == 0 ? -frame.margins.left : Int(fill.rect.x)
        let right = edge(right: Int(fill.rect.x + fill.rect.z))
        let top = vertical ? edge(above: row) : row * height
        let bottom = vertical ? edge(below: row) : (row + 1) * height
        var quad = placed
        quad.rect = .init(Int32(left), Int32(top), Int32(right - left), Int32(bottom - top))
        return quad
    }

    private func appendImages(_ layer: UInt32, in band: Range<Int32>, to result: inout [GlyphQuad]) {
        for (index, image) in frame.images.enumerated() where image.layer == layer && frame.imagePixels[image.generation] != nil {
            let place = SIMD4<Int32>(ImagePlace(image, in: frame, scale: page.scale).target)
            let quad = GlyphQuad(rect: place, origin: .zero, color: .init(0, 0, 0, GlyphQuad.image))
            guard var part = quad.clipped(to: band) else { continue }
            part.origin = .init(Int32(index), 0)
            result.append(part)
        }
    }

    func batches() -> [GlyphQuad] {
        var result = [GlyphQuad]()
        var index = 0
        while index < rows.count {
            let first = rows[index]
            while index + 1 < rows.count && rows[index + 1] == rows[index] + 1 { index += 1 }
            let last = rows[index]
            let band = Int32(edge(above: first))..<Int32(edge(below: last))
            result.append(.backdrop(-frame.margins.left, Int(band.lowerBound), edge(right: width) + frame.margins.left,
                                    band.count, frame.background, alpha: frame.paint.backgroundAlpha))
            appendImages(0, in: band, to: &result)
            for row in first...last {
                for item in layout[row].backgrounds { result.append(extended(item, row: row)) }
            }
            appendImages(1, in: band, to: &result)
            if let cursor, cursor.block { appendCursor(cursor, in: band, to: &result) }
            // Neighboring ink must be clipped to avoid blending outside the band twice.
            for (row, line) in layout.enumerated() where line.extent(at: row).overlaps(first...last) {
                for (column, item) in line.glyphs {
                    guard var part = item.placed(at: row * height).clipped(to: band) else { continue }
                    if let cursor, cursor.block, row == cursor.row, column == cursor.column {
                        let text = cursor.textColor
                        part.color = .init(text.r, text.g, text.b, part.color.w)
                        part.opacity = 255
                    }
                    appendInk(part, to: &result)
                }
            }
            if let cursor, !cursor.block { appendCursor(cursor, in: band, to: &result) }
            appendImages(2, in: band, to: &result)
            index += 1
        }
        return result
    }
}
