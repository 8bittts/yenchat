import GhosttyVt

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
    let color: SIMD4<UInt8>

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
        var items = [GlyphQuad]()
        var ink: ClosedRange<Int>
    }
    let frame: FrameModel
    let page: GlyphPage
    private let layout: [Row]
    private let cursor: [GlyphQuad]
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
        var built = [Row]()
        for (row, line) in frame.lines.enumerated() {
            if canReuse, let prior, prior.layout.indices.contains(row) {
                let before = prior.frame.lines[row]
                if before.id == line.id && before.revision == line.revision && before.selection == line.selection {
                    built.append(prior.layout[row])
                    continue
                }
            }
            built.append(try Self.shape(frame, row, page))
        }
        let overlay = try Self.cursorItems(frame, page)
        cursor = overlay
        layout = built
        rows = frame.rowsToDraw(after: old) { _, row in
            let now = Self.ink(built[row], cursor: frame.cursor?.y == row ? overlay : [], height: h)
            guard let prior else { return now }
            let then = Self.ink(prior.layout[row], cursor: old?.cursor?.y == row ? prior.cursor : [], height: h)
            return min(now.lowerBound, then.lowerBound)...max(now.upperBound, then.upperBound)
        }
    }

    private static func ink(_ row: Row, cursor: [GlyphQuad], height: Int) -> ClosedRange<Int> {
        var bounds = row.ink
        for item in cursor {
            let lo = min(bounds.lowerBound, Int(item.rect.y) / height)
            let hi = max(bounds.upperBound, Int(item.rect.y + item.rect.w - 1) / height)
            bounds = lo...hi
        }
        return bounds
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
                result.items.append(.fill(col * w, row * h, cell.wide == 1 ? 2 * w : w, h, bg))
            }
            if cell.flags & StyleBit.invisible != 0 || cell.text.isEmpty || cell.text == " " { continue }
            let tile = try page.tile(cell.text, flags: cell.flags)
            let y = row * h + tile.dy
            let lo = min(result.ink.lowerBound, max(0, y) / h)
            let hi = max(result.ink.upperBound, (y + tile.height - 1) / h)
            result.ink = lo...hi
            result.items.append(.glyph(tile, at: col * w, row * h, color: fg))
        }
        return result
    }

    private static func cursorItems(_ frame: FrameModel, _ page: GlyphPage) throws -> [GlyphQuad] {
        guard let c = frame.cursor, c.visible, frame.lines.indices.contains(c.y),
            !(frame.focused && c.blinking && !frame.cursorBlinkOn)
        else { return [] }
        let scale = page.scale
        let w = frame.cellWidth * scale
        let h = frame.cellHeight * scale
        let x = c.x * w
        let y = c.y * h
        let color = frame.cursorColor ?? frame.foreground
        let thin = max(1, Int((Double(frame.cellWidth) / 8).rounded())) * scale
        switch frame.focused ? c.style : GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue {
        case GHOSTTY_CURSOR_STYLE_BAR.rawValue:
            return [.fill(x, y, thin, h, color)]
        case GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue:
            return [.fill(x, y + h - thin, w, thin, color)]
        case GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue:
            return [
                .fill(x, y, w, scale, color), .fill(x, y + h - scale, w, scale, color),
                .fill(x, y, scale, h, color), .fill(x + w - scale, y, scale, h, color),
            ]
        default:
            var items: [GlyphQuad] = [.fill(x, y, w, h, color)]
            let cells = frame.lines[c.y].cells
            if cells.indices.contains(c.x) {
                let cell = cells[c.x]
                if cell.wide != 2 && !cell.text.isEmpty {
                    let tile = try page.tile(cell.text, flags: cell.flags)
                    items.append(.glyph(tile, at: x, y, color: frame.background))
                }
            }
            return items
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
            // An unchanged row can send ink into a cleared band. Clip it to avoid blending outside the band twice.
            for line in layout where line.ink.overlaps(first...last) {
                for item in line.items {
                    if let part = item.clipped(to: band) { result.append(part) }
                }
            }
            for item in cursor { if let part = item.clipped(to: band) { result.append(part) } }
            index += 1
        }
        return result
    }
}
