import Foundation

/// The content rectangle is in flipped view points after leading and top insets.
/// The font must have been measured at the supplied backing scale.
struct PhysicalViewGeometry: Equatable, Sendable {
    let scale: Int
    /// The pane assigns the revision when it commits this fit.
    private(set) var grid: Geometry
    let layerFrame: CGRect
    let drawableSize: CGSize
    /// Unused right and bottom space in points, including fractional pixels.
    let padding: CGSize

    init(content: CGRect, font: PhysicalFont, scale: Int) throws {
        guard scale == 1 || scale == 2, scale == font.displayScale,
              content.origin.x.isFinite, content.origin.y.isFinite else {
            throw VTError.host("Invalid physical view origin or scale")
        }
        let factor = CGFloat(scale)
        func fit(_ points: CGFloat, cell: Int) throws -> UInt16 {
            guard let pixels = Int(exactly: (points * factor).rounded(.down)), pixels >= cell,
                  pixels / cell <= Int(UInt16.max) / cell else {
                throw VTError.host("Physical grid does not fit the view or PTY winsize")
            }
            return UInt16(pixels / cell)
        }
        self.scale = scale
        grid = try Geometry(cols: fit(content.size.width, cell: font.width),
                            rows: fit(content.size.height, cell: font.height),
                            cellWidth: UInt32(font.width), cellHeight: UInt32(font.height))
        drawableSize = CGSize(width: CGFloat(grid.widthPixels), height: CGFloat(grid.heightPixels))
        let size = CGSize(width: drawableSize.width / factor, height: drawableSize.height / factor)
        layerFrame = CGRect(origin: content.origin, size: size)
        padding = CGSize(width: content.size.width - size.width, height: content.size.height - size.height)
    }

    static func fitting(_ content: CGRect, font: PhysicalFont) throws -> Self? {
        guard content.size.width.isFinite, content.size.height.isFinite else {
            throw VTError.host("Invalid physical content size")
        }
        let factor = CGFloat(font.displayScale)
        guard content.size.width * factor >= CGFloat(font.width),
              content.size.height * factor >= CGFloat(font.height) else { return nil }
        return try Self(content: content, font: font, scale: font.displayScale)
    }

    mutating func commit(to pane: Pane) throws -> Bool {
        try pane.core.perform { _ in
            if pane.renderHoldActive { return false }
            var request = grid
            request.revision = pane.core.geometry.revision
            if request != pane.core.geometry {
                try pane.resize(cols: grid.cols, rows: grid.rows, cellWidth: grid.cellWidth, cellHeight: grid.cellHeight)
            }
            grid = pane.core.geometry
            return true
        }
    }

    func imeRect(column: Int, row: Int) -> CGRect? {
        guard (0..<Int(grid.cols)).contains(column), (0..<Int(grid.rows)).contains(row) else { return nil }
        let width = CGFloat(grid.cellWidth) / CGFloat(scale)
        let height = CGFloat(grid.cellHeight) / CGFloat(scale)
        return CGRect(x: layerFrame.origin.x + CGFloat(column) * width,
                      y: layerFrame.origin.y + CGFloat(row) * height, width: width, height: height)
    }

    /// Drags may leave the grid. The gesture and mouse encoders apply different clipping rules.
    func selectionPoint(_ point: CGPoint) throws -> CGPoint {
        let x = (point.x - layerFrame.origin.x) * CGFloat(scale)
        let y = (point.y - layerFrame.origin.y) * CGFloat(scale)
        guard Int(exactly: x.rounded(.towardZero)) != nil, Int(exactly: y.rounded(.towardZero)) != nil else {
            throw VTError.host("Invalid physical selection point")
        }
        return CGPoint(x: x, y: y)
    }

    func mousePoint(_ point: CGPoint) throws -> (x: Float, y: Float) {
        let pixels = try selectionPoint(point)
        let x = Float(pixels.x), y = Float(pixels.y)
        // SGR pixel mode rounds the Float position to a signed 32-bit integer.
        guard Int32(exactly: x.rounded()) != nil, Int32(exactly: y.rounded()) != nil else {
            throw VTError.host("Invalid physical mouse point")
        }
        return (x, y)
    }
}
