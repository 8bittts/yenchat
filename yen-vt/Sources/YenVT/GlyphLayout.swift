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

    /// Whether the glyph has its own colors, which no opacity or contrast changes.
    var isIntrinsic: Bool { color.w == 1 }

    /// The tile in its cell, without a color.
    static func glyph(_ tile: GlyphTile) -> Self {
        Self(
            rect: .init(Int32(tile.dx), Int32(tile.dy), Int32(tile.width), Int32(tile.height)),
            origin: .init(Int32(tile.x), Int32(tile.y)), color: .init(0, 0, 0, tile.intrinsicColor ? 1 : 0))
    }

    var rect: SIMD4<Int32>
    var origin: SIMD2<Int32>
    var color: SIMD4<UInt8>
    var opacity: UInt8 = 255
    /// The background under text, which weighs its coverage in a corrected linear blend.
    var paper = RGB(0, 0, 0)

    /// The rows that the quad and `ink` reach, counted from the row of the quad.
    func ink(_ height: Int32, with ink: ClosedRange<Int>) -> ClosedRange<Int> {
        let bottom = rect.y + rect.w
        guard rect.y < 0 || bottom > height else { return ink }
        return min(ink.lowerBound, rect.y < 0 ? Int((rect.y - height + 1) / height) : 0)...max(ink.upperBound, Int((bottom - 1) / height))
    }

    func moved(right: Int32, up: Int32) -> GlyphQuad {
        var quad = self
        quad.rect.x += right
        quad.rect.y -= up
        return quad
    }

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
        /// The background and the opacity of the next ink.
        var paper = RGB(0, 0, 0), opacity: UInt8 = 255
        /// Set when text must stay readable.
        let contrast: PaintSettings?

        init(_ paint: PaintSettings) { contrast = paint.minimumContrast > 1 ? paint : nil }

        private mutating func put(_ quad: GlyphQuad, at column: Int, drawn: Bool = false) {
            var quad = quad
            if !quad.isIntrinsic {
                (quad.opacity, quad.paper) = (opacity, paper)
                if !drawn, let contrast { quad.contrast(with: paper, by: contrast) }
            }
            glyphs.append((column, quad))
        }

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
            put(.fill(x, rows.lowerBound, cells * font.width, rows.count, color), at: column)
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
            put(.fill(x, upper, width, thickness, color), at: column)
            if lower < end { put(.fill(x, lower, width, end - lower, color), at: column) }
            if end > font.height { ink = ink.lowerBound...max(ink.upperBound, 1) }
        }

        mutating func text(_ tiles: GlyphPage.Glyphs, at column: Int, x: Int, height: Int, color: RGB, drawn: Bool = false) {
            for tile in tiles { text(.glyph(tile), at: column, x: x, height: height, color: color, drawn: drawn) }
        }

        /// `drawn` text is a shape that fills its cell, so it keeps its color.
        mutating func text(_ glyph: GlyphQuad, at column: Int, x: Int, height: Int, color: RGB, drawn: Bool) {
            ink = glyph.ink(Int32(height), with: ink)
            var quad = glyph
            quad.rect.x += Int32(x)
            (quad.color.x, quad.color.y, quad.color.z) = (color.r, color.g, color.b)
            put(quad, at: column, drawn: drawn)
        }

        /// The plain run that the reader found, without a decoration and on the pane's own background.
        mutating func plain(_ tiles: GlyphPage.TileReader, width: Int, height: Int, color: RGB) throws {
            let color = SIMD4(color.r, color.g, color.b, 0), opacity = opacity, paper = paper
            let reached = try tiles.readPlain(width: width, height: Int32(height), into: &glyphs) { quad in
                quad.color |= color
                if !quad.isIntrinsic { (quad.opacity, quad.paper) = (opacity, paper) }
            }
            ink = min(ink.lowerBound, reached.lowerBound)...max(ink.upperBound, reached.upperBound)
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
            put(quad, at: column)
            include(top: strip.top, rows: strip.rows.count, height: height)
        }

        mutating func curly(_ wave: CurlyUnderline, at column: Int, x: Int, height: Int, color: RGB) {
            let rows = wave.coverage.count / wave.pitch
            let rect = SIMD4<Int32>(Int32(x - wave.padding), Int32(wave.top), Int32(wave.pitch), Int32(rows))
            let quad = GlyphQuad(rect: rect, origin: .zero, color: .init(color.r, color.g, color.b, GlyphQuad.curl))
            put(quad, at: column)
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
        // A look into `prior` for each row would copy its frame each time.
        let oldLines = canReuse ? old?.lines ?? [] : [], oldRows = prior?.layout ?? [], oldComposed = prior?.composed?.row
        let oldSplit = old?.cursor.flatMap { cursor in
            old.flatMap { $0.lines.indices.contains(cursor.y) ? GlyphRun.split($0, row: cursor.y) : nil }.map { (cursor.y, $0) }
        }
        let sameColors = old?.selectionColors == frame.selectionColors, full = frame.dirty == "full"
        var positions = RowFinder(oldLines)
        let font = page.physical
        cursor = CursorPaint(frame, scale: CGFloat(page.scale), font: page.regularFont, physical: font)
        let composed = ComposedText(frame)
        self.composed = composed
        var shaped = 0
        var built = [Row]()
        built.reserveCapacity(frame.lines.count)
        var patterns = prior?.patterns
        var curl = prior?.curl
        for (row, line) in frame.lines.enumerated() {
            // The viewport cursor breaks runs even when terminal visibility or blinking hides its paint.
            let split = GlyphRun.split(frame, row: row)
            if let index = positions.index(of: line.id), composed?.row != row, oldComposed != index,
               split == (oldSplit?.0 == index ? oldSplit?.1 : nil), sameColors || line.selection == nil,
               oldLines[index].selection == line.selection, oldLines[index].highlights == line.highlights,
               Self.sameCells(oldLines[index], line, full: full) {
                built.append(oldRows[index])
                continue
            }
            shaped += 1
            built.append(try Self.shape(frame, row, page, font: font, cursor: split, composed: composed?.row == row ? composed : nil,
                                        patterns: &patterns, curl: &curl))
        }
        self.patterns = patterns
        self.curl = curl
        shapedRows = shaped
        layout = built
        let oldCursor = prior?.cursor
        rows = frame.rowsToDraw(after: old) { [cursor] _, row in
            let now = built[row].damage(at: row, height: h, cursor: cursor)
            guard oldRows.indices.contains(row) else { return now }
            let then = oldRows[row].damage(at: row, height: h, cursor: oldCursor)
            return min(now.lowerBound, then.lowerBound)...max(now.upperBound, then.upperBound)
        }
    }

    private static func sameCells(_ lhs: RowModel, _ rhs: RowModel, full: Bool) -> Bool {
        if !full && lhs.revision == rhs.revision { return true }
        // Scrolling can refresh every revision.
        return lhs.cells.elementsEqual(rhs.cells) { $0.looksLike($1) }
    }

    private static func shape(_ frame: FrameModel, _ row: Int, _ page: GlyphPage, font physical: PhysicalFont?,
                              cursor: Int?, composed: ComposedText?,
                              patterns: inout UnderlinePatterns?, curl: inout CurlyUnderline?) throws -> Row {
        let h = frame.cellHeight * page.scale
        let w = frame.cellWidth * page.scale
        let line = frame.lines[row], cells = line.cells, paint = frame.paint
        let shaped = page.substitutions(line, cursor: cursor)
        var tiles = page.glyphs(of: shaped)
        let paper = paint.paper(frame.background, alpha: 0, over: frame.background)
        var result = Row(paint)
        result.glyphs.reserveCapacity(tiles.count)
        // The reference keeps text steady under SGR 5. Only the cursor blinks.
        let decorations: UInt16 = physical == nil ? 0
            : (7 << 8) | StyleBit.strikethrough | StyleBit.overline | StyleBit.blink | StyleBit.faint
        let supported = StyleBit.inverse | StyleBit.bold | StyleBit.italic | StyleBit.invisible | decorations
        let marked = line.selection != nil || !line.highlights.isEmpty, faint = paint.faintAlpha
        let quick = StyleBit.bold | StyleBit.italic | StyleBit.faint | StyleBit.blink
        let looksAtEach = physical == nil || marked || composed != nil || result.contrast != nil
        var next = 0
        while next < cells.count {
            let col = next
            next += 1
            if composed?.columns.contains(col) == true { continue }
            let flags = cells[col].flags, underline = StyleBit.underline(flags)
            guard flags & ~supported == 0, underline <= 5 else {
                throw VTError.host("Unsupported decoration")
            }
            // A late presentation selector can give the spacer its own background and decorations.
            let owner = cells[col].leadingColumn(col), x = col * w
            let mark = marked ? line.mark(owner) : nil
            var fg = cells[col].foreground ?? frame.foreground
            result.paper = paper
            result.opacity = flags & StyleBit.faint != 0 ? faint : 255
            // All cells of a run have one ink, so a plain one needs no look at each cell.
            let plain = !looksAtEach && flags & ~quick == 0 ? tiles.plainCells(from: col) : 0
            if plain > 0, cells[col..<col + plain].allSatisfy({ $0.background == nil }) {
                try result.plain(tiles, width: w, height: h, color: fg)
                next = col + plain
                continue
            }
            if mark != nil || cells[col].background != nil || flags & StyleBit.inverse != 0 {
                let colors = cells[col].colors(in: frame, mark: mark), cover = paint.alpha(of: cells[col], mark: mark)
                fg = colors.foreground
                // A later frame can place an image behind this cached row, even under a cell matching the backdrop.
                if cover > 0 {
                    var fill = GlyphQuad.fill(x, 0, w, h, colors.background)
                    fill.opacity = cover
                    result.backgrounds.append(fill)
                }
                result.paper = paint.paper(colors.background, alpha: cover, over: frame.background)
            }
            if flags & StyleBit.invisible != 0 { continue }
            if underline != 0, let physical {
                let color = cells[col].underlineColor ?? fg
                switch underline {
                case 1: result.line(physical.underline, at: owner, x: x, font: physical, color: color)
                case 2: result.doubleUnderline(at: owner, x: x, font: physical, color: color)
                case 3:
                    let wave = try curl ?? CurlyUnderline(physical)
                    curl = wave
                    result.curly(wave, at: owner, x: x, height: h, color: color)
                default:
                    let strips = try patterns ?? UnderlinePatterns(physical)
                    patterns = strips
                    result.segmented(underline == 4 ? strips.dots : strips.dashes, in: strips,
                                     at: owner, x: x, height: h, color: color)
                }
            }
            if flags & StyleBit.overline != 0, let physical {
                result.line(physical.overline, at: owner, x: x, font: physical, color: fg)
            }
            let content = cells[col].content
            // The library places the parts of an image that placeholder cells ask for.
            if cells[col].wide != 2, !content.isBlank, content.scalar != RunSplitter.placeholder {
                let drawn = PaintSettings.isDrawn(content.scalar)
                if shaped.decided?.contains(col) ?? true {
                    try tiles.read(col) { result.text($0, at: col, x: x, height: h, color: fg, drawn: drawn) }
                } else {
                    result.text(try page.glyphs(cells[col].text, flags: flags, wide: cells[col].wide == 1), at: col, x: x,
                                height: h, color: fg, drawn: drawn)
                }
            }
            if flags & StyleBit.strikethrough != 0, let physical {
                result.line(physical.strike, at: owner, x: x, font: physical, color: fg)
            }
        }
        if let composed {
            (result.paper, result.opacity) = (paper, 255)
            try result.compose(composed, in: frame, page: page)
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
        result.reserveCapacity(rows.reduce(8) { $0 + layout[$1].backgrounds.count + layout[$1].glyphs.count })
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
