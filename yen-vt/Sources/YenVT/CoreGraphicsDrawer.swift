// The one FrameDrawing here: CoreGraphics plus CoreText, one CTLine per cell.
// It draws cell backgrounds, text, underline styles, strikethrough, overline,
// images, the cursor in its style, and input-method marked text, all from the
// frame the render state produced. Shaped text and image textures come from
// DrawCaches. It shapes no run across cells, so it draws no ligatures.
import CoreGraphics
import CoreText
import Foundation
import GhosttyVt

/// GhosttyStyleFlags bits the drawer reads (style.h).
enum StyleBit {
    static let bold: UInt16 = 0x1
    static let italic: UInt16 = 0x2
    static let faint: UInt16 = 0x4
    static let inverse: UInt16 = 0x10
    static let invisible: UInt16 = 0x20
    static let strikethrough: UInt16 = 0x40
    static let overline: UInt16 = 0x80
    static func underline(_ flags: UInt16) -> UInt16 { (flags >> 8) & 0x7 }
}

/// Where decorations sit in a cell, from the regular font's metrics.
private struct LineMetrics {
    let descent: CGFloat
    let thickness: CGFloat
    /// The underline's offset below the baseline, positive.
    let underlineDrop: CGFloat
    let strikeRise: CGFloat

    init(_ font: CTFont) {
        descent = CTFontGetDescent(font)
        thickness = max(1, CTFontGetUnderlineThickness(font).rounded())
        underlineDrop = max(1, (-CTFontGetUnderlinePosition(font)).rounded())
        strikeRise = (CTFontGetXHeight(font) / 2).rounded()
    }
}

public struct CoreGraphicsDrawer: FrameDrawing {
    public let font: FontSpec
    let caches = DrawCaches()
    /// False only in the negative control that draws without the caches.
    let caching: Bool

    public init(font: FontSpec) {
        self.init(font: font, caching: true)
    }

    init(font: FontSpec, caching: Bool) {
        self.font = font
        self.caching = caching
    }

    public func draw(_ frame: FrameModel, images: [UInt64: ImagePixels], into ctx: CGContext, scale: CGFloat) {
        let ch = CGFloat(frame.cellHeight)
        let height = CGFloat(frame.rows) * ch
        ctx.saveGState()
        ctx.setShouldSmoothFonts(false)
        ctx.scaleBy(x: scale, y: scale)
        fill(ctx, frame.background, CGRect(x: 0, y: 0, width: CGFloat(frame.cols * frame.cellWidth), height: height))
        let metrics = LineMetrics(font.font(bold: false, italic: false))
        let shaped = caches.shapedRows(frame.lines, caching: caching) { shape($0) }
        for (y, line) in frame.lines.enumerated() {
            drawRow(ctx, frame, line, shaped[y], bottom: height - CGFloat(y + 1) * ch, metrics: metrics)
        }
        drawImages(ctx, frame, images, height: height)
        drawCursor(ctx, frame, shaped, height: height, metrics: metrics)
        drawPreedit(ctx, frame, height: height, metrics: metrics)
        ctx.restoreGState()
    }

    // MARK: Cells

    /// One CTLine per drawn cell. The color comes from the context, so a row's
    /// shaping survives selection, inverse and cursor color changes.
    private func shape(_ line: RowModel) -> ShapedRow {
        line.cells.map { cell in
            guard cell.wide != 2, !cell.text.isEmpty else { return nil }
            let f = font.font(bold: cell.flags & StyleBit.bold != 0, italic: cell.flags & StyleBit.italic != 0)
            return shapeText(cell.text, font: f)
        }
    }

    private func shapeText(_ text: String, font f: CTFont) -> CTLine {
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): f,
            NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true,
        ]
        return CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
    }

    private func drawRow(_ ctx: CGContext, _ frame: FrameModel, _ line: RowModel, _ shaped: ShapedRow,
                         bottom: CGFloat, metrics: LineMetrics) {
        let cw = CGFloat(frame.cellWidth)
        for (x, cell) in line.cells.enumerated() where cell.wide != 2 {
            let rect = CGRect(x: CGFloat(x) * cw, y: bottom, width: cw * (cell.wide == 1 ? 2 : 1),
                              height: CGFloat(frame.cellHeight))
            let selected = line.selection.map { $0.contains(x) } ?? false
            var fg = cell.foreground ?? frame.foreground
            var bg = cell.background ?? frame.background
            if (cell.flags & StyleBit.inverse != 0) != selected { swap(&fg, &bg) }
            if bg != frame.background { fill(ctx, bg, rect) }
            guard cell.flags & StyleBit.invisible == 0 else { continue }
            if x < shaped.count, let text = shaped[x] {
                let alpha: CGFloat = cell.flags & StyleBit.faint != 0 ? 0.5 : 1
                drawText(ctx, text, color: cg(fg, alpha: alpha), at: CGPoint(x: rect.minX, y: bottom + metrics.descent))
            }
            drawDecorations(ctx, cell, fg: fg, rect: rect, metrics: metrics)
        }
    }

    private func drawText(_ ctx: CGContext, _ line: CTLine, color: CGColor, at point: CGPoint) {
        ctx.setFillColor(color)
        ctx.textPosition = point
        CTLineDraw(line, ctx)
    }

    // MARK: Decorations

    private func drawDecorations(_ ctx: CGContext, _ cell: CellModel, fg: RGB, rect: CGRect, metrics m: LineMetrics) {
        let t = m.thickness
        let baseline = rect.minY + m.descent
        let underline = StyleBit.underline(cell.flags)
        if underline != 0 {
            let color = cg(cell.underlineColor ?? fg, alpha: 1)
            let y = max(rect.minY, (baseline - m.underlineDrop - t / 2).rounded(.down))
            drawUnderline(ctx, kind: underline, rect: rect, y: y, thickness: t, color: color)
        }
        if cell.flags & StyleBit.strikethrough != 0 {
            fill(ctx, cg(fg, alpha: 1), CGRect(x: rect.minX, y: baseline + m.strikeRise, width: rect.width, height: t))
        }
        if cell.flags & StyleBit.overline != 0 {
            fill(ctx, cg(fg, alpha: 1), CGRect(x: rect.minX, y: rect.maxY - t, width: rect.width, height: t))
        }
    }

    /// GhosttySgrUnderline: 1 single, 2 double, 3 curly, 4 dotted, 5 dashed.
    private func drawUnderline(_ ctx: CGContext, kind: UInt16, rect: CGRect, y: CGFloat, thickness t: CGFloat,
                               color: CGColor) {
        let line = { (y: CGFloat) in self.fill(ctx, color, CGRect(x: rect.minX, y: y, width: rect.width, height: t)) }
        switch kind {
        case 2:
            line(y)
            line(y + 2 * t)
        case 3:
            drawCurly(ctx, rect: rect, y: y, thickness: t, color: color)
        case 4:
            dashes(ctx, rect: rect, y: y, thickness: t, on: t, off: t, color: color)
        case 5:
            let dash = max(3 * t, (rect.width / 3).rounded())
            dashes(ctx, rect: rect, y: y, thickness: t, on: dash, off: max(t, (dash / 2).rounded()), color: color)
        default:
            line(y)
        }
    }

    private func dashes(_ ctx: CGContext, rect: CGRect, y: CGFloat, thickness t: CGFloat, on: CGFloat, off: CGFloat,
                        color: CGColor) {
        var x = rect.minX
        while x < rect.maxX {
            fill(ctx, color, CGRect(x: x, y: y, width: min(on, rect.maxX - x), height: t))
            x += on + off
        }
    }

    /// One period of a wave per cell, so neighboring cells join.
    private func drawCurly(_ ctx: CGContext, rect: CGRect, y: CGFloat, thickness t: CGFloat, color: CGColor) {
        let amplitude = max(1, t)
        let mid = y + amplitude + t / 2
        let path = CGMutablePath()
        path.move(to: CGPoint(x: rect.minX, y: mid))
        let steps = max(8, Int(rect.width))
        for i in 1...steps {
            let fraction = CGFloat(i) / CGFloat(steps)
            path.addLine(to: CGPoint(x: rect.minX + rect.width * fraction,
                                     y: mid + amplitude * sin(fraction * 2 * .pi)))
        }
        ctx.saveGState()
        ctx.setStrokeColor(color)
        ctx.setLineWidth(t)
        ctx.addPath(path)
        ctx.strokePath()
        ctx.restoreGState()
    }

    // MARK: Images

    private func drawImages(_ ctx: CGContext, _ frame: FrameModel, _ images: [UInt64: ImagePixels], height: CGFloat) {
        for p in frame.images {
            guard let px = images[p.generation],
                  let image = caches.texture(p.generation, caching: caching, make: { cgImage(px) }) else { continue }
            let src = CGRect(x: Int(p.sourceX), y: Int(p.sourceY),
                             width: Int(p.sourceWidth == 0 ? UInt32(px.width) : p.sourceWidth),
                             height: Int(p.sourceHeight == 0 ? UInt32(px.height) : p.sourceHeight))
            guard let cropped = image.cropping(to: src) else { continue }
            let x = CGFloat(p.column) * CGFloat(frame.cellWidth)
            let top = CGFloat(p.row) * CGFloat(frame.cellHeight)
            let w = CGFloat(p.pixelWidth)
            let h = CGFloat(p.pixelHeight)
            ctx.draw(cropped, in: CGRect(x: x, y: height - top - h, width: w, height: h))
        }
        caches.keepTextures(Set(frame.images.map(\.generation)))
    }

    // MARK: Cursor and marked text

    /// The cursor in its style; a hollow block while unfocused, as the
    /// reference draws it; hidden in the off phase of a blinking style.
    private func drawCursor(_ ctx: CGContext, _ frame: FrameModel, _ shaped: [ShapedRow], height: CGFloat,
                            metrics: LineMetrics) {
        guard let c = frame.cursor, c.visible, c.y < frame.rows else { return }
        if frame.focused && c.blinking && !frame.cursorBlinkOn { return }
        let cw = CGFloat(frame.cellWidth)
        let ch = CGFloat(frame.cellHeight)
        let rect = CGRect(x: CGFloat(c.x) * cw, y: height - CGFloat(c.y + 1) * ch, width: cw, height: ch)
        let color = cg(frame.cursorColor ?? frame.foreground, alpha: 1)
        let style = frame.focused ? c.style : GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue
        let thin = max(1, (cw / 8).rounded())
        switch style {
        case GHOSTTY_CURSOR_STYLE_BAR.rawValue:
            fill(ctx, color, CGRect(x: rect.minX, y: rect.minY, width: thin, height: ch))
        case GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue:
            fill(ctx, color, CGRect(x: rect.minX, y: rect.minY, width: cw, height: thin))
        case GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue:
            ctx.setFillColor(color)
            ctx.beginPath()
            ctx.addRect(rect)
            if cw > 2 && ch > 2 { ctx.addRect(rect.insetBy(dx: 1, dy: 1)) }
            ctx.fillPath(using: .evenOdd)
        default:
            fill(ctx, color, rect)
            // The glyph under a block cursor shows in the background color.
            if c.y < shaped.count, c.x < shaped[c.y].count, let text = shaped[c.y][c.x] {
                drawText(ctx, text, color: cg(frame.background, alpha: 1),
                         at: CGPoint(x: rect.minX, y: rect.minY + metrics.descent))
            }
        }
    }

    /// Marked text of an input method, over the cells from the cursor on,
    /// underlined, one cell per character and two for a wide one.
    private func drawPreedit(_ ctx: CGContext, _ frame: FrameModel, height: CGFloat, metrics: LineMetrics) {
        guard let text = frame.preedit, !text.isEmpty, let c = frame.cursor, c.y < frame.rows else { return }
        let cw = CGFloat(frame.cellWidth)
        let ch = CGFloat(frame.cellHeight)
        let regular = font.font(bold: false, italic: false)
        var x = CGFloat(c.x) * cw
        let bottom = height - CGFloat(c.y + 1) * ch
        for character in text {
            let rect = CGRect(x: x, y: bottom, width: cw * CGFloat(cellWidth(of: character)), height: ch)
            fill(ctx, frame.background, rect)
            drawText(ctx, shapeText(String(character), font: regular), color: cg(frame.foreground, alpha: 1),
                     at: CGPoint(x: rect.minX, y: bottom + metrics.descent))
            let y = max(rect.minY, (bottom + metrics.descent - metrics.underlineDrop - metrics.thickness / 2)
                .rounded(.down))
            fill(ctx, frame.foreground, CGRect(x: rect.minX, y: y, width: rect.width, height: metrics.thickness))
            x = rect.maxX
        }
    }

    // MARK: Helpers

    private func fill(_ ctx: CGContext, _ color: RGB, _ rect: CGRect) {
        fill(ctx, cg(color, alpha: 1), rect)
    }

    private func fill(_ ctx: CGContext, _ color: CGColor, _ rect: CGRect) {
        ctx.setFillColor(color)
        ctx.fill(rect)
    }

    private func cg(_ c: RGB, alpha: CGFloat) -> CGColor {
        CGColor(srgbRed: CGFloat(c.r) / 255, green: CGFloat(c.g) / 255, blue: CGFloat(c.b) / 255, alpha: alpha)
    }

    private func cgImage(_ px: ImagePixels) -> CGImage? {
        guard let provider = CGDataProvider(data: Data(px.rgba) as CFData) else { return nil }
        return CGImage(width: px.width, height: px.height, bitsPerComponent: 8, bitsPerPixel: 32,
                       bytesPerRow: px.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}

/// Cells a marked-text character covers: two for East Asian wide and emoji
/// ranges, else one. The terminal decides widths for real output; marked
/// text never reaches it, so the drawer estimates.
func cellWidth(of character: Character) -> Int {
    let wide: [ClosedRange<UInt32>] = [0x1100...0x115F, 0x2E80...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF,
                                        0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x1F300...0x1FAFF,
                                        0x20000...0x3FFFD]
    return character.unicodeScalars.contains { s in wide.contains { $0.contains(s.value) } } ? 2 : 1
}
