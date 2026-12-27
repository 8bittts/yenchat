import CoreText

/// A loaded face and how its glyphs are drawn.
struct TextFace {
    let font: CTFont
    /// The line width that makes a synthetic bold, in physical pixels.
    var stroke: CGFloat?

    /// Synthetic styles use the engine's numbers from font/face/coretext.zig: a slant of 15 degrees, and one
    /// pixel of stroke for each 14 points. The stroke does not grow with the display scale.
    static func slanted(_ font: CTFont) -> TextFace {
        var slant = CGAffineTransform(a: 1, b: 0, c: 0.267949, d: 1, tx: 0, ty: 0)
        return TextFace(font: CTFontCreateCopyWithAttributes(font, 0, &slant, nil))
    }

    static func thickened(_ font: CTFont, points: CGFloat) -> TextFace {
        TextFace(font: font, stroke: max(points / 14, 1))
    }

    func bounds(_ id: CGGlyph) -> CGRect {
        var glyph = id
        let ink = CTFontGetBoundingRectsForGlyphs(font, .horizontal, &glyph, nil, 1)
        return stroke.map { ink.insetBy(dx: -$0 / 2, dy: -$0 / 2) } ?? ink
    }

    func draw(_ glyphs: [CGGlyph], at positions: [CGPoint], in context: CGContext) {
        if let stroke {
            context.setTextDrawingMode(.fillStroke)
            context.setLineWidth(stroke)
        }
        CTFontDrawGlyphs(font, glyphs, positions, glyphs.count, context)
        context.setTextDrawingMode(.fill)
    }
}
