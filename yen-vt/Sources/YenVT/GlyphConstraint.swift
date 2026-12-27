import CoreGraphics

/// Fits a glyph to its cells, as RenderOptions.Constraint in the engine's font/Glyph.zig.
struct GlyphConstraint: Hashable {
    enum Size { case none, fit, cover, coverOneCell, stretch }
    enum Align { case none, start, end, center, centerOneCell }

    var size = Size.none
    var horizontal = Align.none, vertical = Align.none
    /// Parts of the face's width and height.
    var left: CGFloat = 0, right: CGFloat = 0, top: CGFloat = 0, bottom: CGFloat = 0

    static let none = GlyphConstraint()
    static let emoji = GlyphConstraint(size: .cover, horizontal: .center, vertical: .center, left: 0.025, right: 0.025)

    /// `glyph` is in pixels from the bottom left of the cell.
    func apply(_ glyph: CGRect, grid: PhysicalFont, cells: Int) -> CGRect {
        guard self != .none else { return glyph }
        let span = grid.advance + CGFloat((cells - 1) * grid.width)
        let factor = min((CGFloat(cells) - left - right) * grid.advance / glyph.width,
                         (1 - top - bottom) * grid.faceHeight / glyph.height)
        let width = glyph.width * factor, height = glyph.height * factor
        let start = left * grid.advance, end = span - width - right * grid.advance
        let low = grid.faceY + bottom * grid.faceHeight
        let high = grid.faceY + grid.faceHeight - height - top * grid.faceHeight
        return CGRect(x: max(start, (start + end) / 2), y: (low + high) / 2, width: width, height: height)
    }
}
