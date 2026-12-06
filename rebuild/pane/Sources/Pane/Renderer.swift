// Draw a render state to a bitmap with CoreGraphics and CoreText, one cell at
// a time (guide-rendering: update, draw, clean). No shaping beyond what a
// per-cell CTLine gives, no ligatures, no font fallback policy of our own.
import CoreGraphics
import CoreText
import Foundation
import GhosttyVt
import ImageIO

struct CellMetrics {
    let width: Int
    let height: Int
    let descent: CGFloat

    /// Cell size from the font's advance and line metrics, rounded up.
    static func of(_ font: CTFont) -> CellMetrics {
        var glyph = CGGlyph()
        var ch: UniChar = 0x4D // "M"
        CTFontGetGlyphsForCharacters(font, &ch, &glyph, 1)
        var advance = CGSize.zero
        CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
        let lineHeight = CTFontGetAscent(font) + CTFontGetDescent(font) + CTFontGetLeading(font)
        return CellMetrics(width: Int(advance.width.rounded(.up)), height: Int(lineHeight.rounded(.up)),
                           descent: CTFontGetDescent(font))
    }
}

/// A highlight span in viewport cells, inclusive.
struct Span {
    let row: Int
    let startX: Int
    let endX: Int
}

struct Frame {
    let image: CGImage
    let lines: [String]
    let dirty: String
    let selectedRows: Int
}

private func rgb(_ c: GhosttyColorRgb) -> CGColor {
    CGColor(red: CGFloat(c.r) / 255, green: CGFloat(c.g) / 255, blue: CGFloat(c.b) / 255, alpha: 1)
}

private let styleBold: UInt16 = 1 << 0
private let styleInverse: UInt16 = 1 << 4

final class Renderer {
    private let state: GhosttyRenderState
    private let rowIterator: GhosttyRenderStateRowIterator
    private let cells: GhosttyRenderStateRowCells
    let font: CTFont
    let boldFont: CTFont
    let metrics: CellMetrics

    init(fontName: String, size: CGFloat) throws {
        var s: GhosttyRenderState?
        var it: GhosttyRenderStateRowIterator?
        var c: GhosttyRenderStateRowCells?
        try check(ghostty_render_state_new(nil, &s), "ghostty_render_state_new")
        try check(ghostty_render_state_row_iterator_new(nil, &it), "row_iterator_new")
        try check(ghostty_render_state_row_cells_new(nil, &c), "row_cells_new")
        state = s!
        rowIterator = it!
        cells = c!
        font = CTFontCreateWithName(fontName as CFString, size, nil)
        boldFont = CTFontCreateCopyWithSymbolicTraits(font, size, nil, .traitBold, .traitBold) ?? font
        metrics = CellMetrics.of(font)
    }

    deinit {
        ghostty_render_state_row_cells_free(cells)
        ghostty_render_state_row_iterator_free(rowIterator)
        ghostty_render_state_free(state)
    }

    /// The only step that reads the terminal. Skipped during a render hold,
    /// so the last finished frame stays (guide-rendering, Render holds).
    func update(from pane: Pane) throws {
        if pane.renderHeld { return }
        try check(ghostty_render_state_update(state, pane.terminal), "ghostty_render_state_update")
    }

    func draw(highlights: [Span]) throws -> Frame {
        var cols: UInt16 = 0
        var rows: UInt16 = 0
        _ = ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_COLS, &cols)
        _ = ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_ROWS, &rows)
        var dirty = GHOSTTY_RENDER_STATE_DIRTY_FALSE
        _ = ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_DIRTY, &dirty)
        var colors = GhosttyRenderStateColors()
        colors.size = MemoryLayout<GhosttyRenderStateColors>.size
        try check(ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_COLORS, &colors), "colors")

        let width = Int(cols) * metrics.width
        let height = Int(rows) * metrics.height
        guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw PaneError(description: "no bitmap context")
        }
        ctx.setFillColor(rgb(colors.background))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        for span in highlights { fillSpan(ctx, span, height: height, color: CGColor(red: 0.85, green: 0.65, blue: 0.1, alpha: 1)) }

        var iterator: GhosttyRenderStateRowIterator? = rowIterator
        try check(ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &iterator), "row iterator")
        var lines: [String] = []
        var selectedRows = 0
        var y = 0
        while ghostty_render_state_row_iterator_next(rowIterator) {
            if drawSelection(ctx, row: y, height: height) { selectedRows += 1 }
            lines.append(try drawRow(ctx, row: y, height: height, colors: colors))
            y += 1
        }
        drawCursor(ctx, height: height, colors: colors)
        try check(ghostty_render_state_clean(state), "ghostty_render_state_clean")
        guard let image = ctx.makeImage() else { throw PaneError(description: "no image") }
        return Frame(image: image, lines: lines, dirty: dirtyName(dirty), selectedRows: selectedRows)
    }

    private func dirtyName(_ d: GhosttyRenderStateDirty) -> String {
        switch d {
        case GHOSTTY_RENDER_STATE_DIRTY_FULL: return "full"
        case GHOSTTY_RENDER_STATE_DIRTY_PARTIAL: return "partial"
        default: return "clean"
        }
    }

    private func cellRect(row: Int, x: Int, count: Int, height: Int) -> CGRect {
        CGRect(x: x * metrics.width, y: height - (row + 1) * metrics.height,
               width: count * metrics.width, height: metrics.height)
    }

    private func fillSpan(_ ctx: CGContext, _ span: Span, height: Int, color: CGColor) {
        ctx.setFillColor(color)
        ctx.fill(cellRect(row: span.row, x: span.startX, count: span.endX - span.startX + 1, height: height))
    }

    /// The row-local selection range (guide-rendering); the color is ours.
    private func drawSelection(_ ctx: CGContext, row: Int, height: Int) -> Bool {
        var sel = GhosttyRenderStateRowSelection()
        sel.size = MemoryLayout<GhosttyRenderStateRowSelection>.size
        guard ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_SELECTION, &sel)
            == GHOSTTY_SUCCESS else { return false }
        fillSpan(ctx, Span(row: row, startX: Int(sel.start_x), endX: Int(sel.end_x)), height: height,
                 color: CGColor(red: 0.25, green: 0.4, blue: 0.75, alpha: 1))
        return true
    }

    private func drawRow(_ ctx: CGContext, row: Int, height: Int, colors: GhosttyRenderStateColors) throws -> String {
        var handle: GhosttyRenderStateRowCells? = cells
        try check(ghostty_render_state_row_get(rowIterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &handle), "row cells")
        var text = ""
        var x = 0
        while ghostty_render_state_row_cells_next(cells) {
            let grapheme = cellText()
            text += grapheme.isEmpty ? " " : grapheme
            drawCell(ctx, grapheme: grapheme, rect: cellRect(row: row, x: x, count: 1, height: height), colors: colors)
            x += 1
        }
        return String(text.reversed().drop(while: { $0 == " " }).reversed())
    }

    private func cellText() -> String {
        var bytes = [UInt8](repeating: 0, count: 64)
        let len: Int = bytes.withUnsafeMutableBufferPointer { buf in
            var b = GhosttyBuffer(ptr: buf.baseAddress, cap: buf.count, len: 0)
            let r = ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &b)
            return r == GHOSTTY_SUCCESS ? b.len : 0
        }
        return String(decoding: bytes[0..<len], as: UTF8.self)
    }

    private func cellColor(_ key: GhosttyRenderStateRowCellsData, fallback: GhosttyColorRgb) -> GhosttyColorRgb {
        var c = GhosttyColorRgb()
        return ghostty_render_state_row_cells_get(cells, key, &c) == GHOSTTY_SUCCESS ? c : fallback
    }

    private func drawCell(_ ctx: CGContext, grapheme: String, rect: CGRect, colors: GhosttyRenderStateColors) {
        var style = GhosttyStyle()
        _ = ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, &style)
        var fg = cellColor(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR, fallback: colors.foreground)
        var bg = cellColor(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, fallback: colors.background)
        let hasOwnBg = ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, &bg)
            == GHOSTTY_SUCCESS
        if style.flags & styleInverse != 0 { swap(&fg, &bg) }
        if hasOwnBg || style.flags & styleInverse != 0 {
            ctx.setFillColor(rgb(bg))
            ctx.fill(rect)
        }
        guard !grapheme.isEmpty else { return }
        let attrs: [CFString: Any] = [
            kCTFontAttributeName: style.flags & styleBold != 0 ? boldFont : font,
            kCTForegroundColorAttributeName: rgb(fg),
        ]
        let line = CTLineCreateWithAttributedString(
            CFAttributedStringCreate(nil, grapheme as CFString, attrs as CFDictionary))
        ctx.textPosition = CGPoint(x: rect.minX, y: rect.minY + metrics.descent)
        CTLineDraw(line, ctx)
    }

    private func drawCursor(_ ctx: CGContext, height: Int, colors: GhosttyRenderStateColors) {
        var cursor = GhosttyRenderStateCursor()
        cursor.size = MemoryLayout<GhosttyRenderStateCursor>.size
        guard ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_CURSOR, &cursor) == GHOSTTY_SUCCESS,
              cursor.visible, cursor.viewport_has_value else { return }
        let color = colors.cursor_has_value ? colors.cursor : colors.foreground
        ctx.setStrokeColor(rgb(color))
        ctx.setLineWidth(1)
        ctx.stroke(cellRect(row: Int(cursor.viewport_y), x: Int(cursor.viewport_x), count: 1, height: height)
            .insetBy(dx: 0.5, dy: 0.5))
    }
}

func writePNG(_ image: CGImage, to url: URL) throws {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        throw PaneError(description: "no PNG destination")
    }
    CGImageDestinationAddImage(dest, image, nil)
    if !CGImageDestinationFinalize(dest) { throw PaneError(description: "PNG write failed") }
}
