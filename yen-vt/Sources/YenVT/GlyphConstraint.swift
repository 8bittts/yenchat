import CoreGraphics

/// Fits a glyph to its cells, as RenderOptions.Constraint in the engine's font/Glyph.zig.
struct GlyphConstraint: Hashable {
    // The generated icon rules hold these raw values.
    enum Size: Int { case none, fit, cover, fitOrCoverOneCell, stretch }
    enum Align: Int { case none, start, end, center, centerOneCell }
    enum Height: Int { case cell, icon }

    var size = Size.none
    var horizontal = Align.none, vertical = Align.none
    var height = Height.cell
    var maximumCells = 2
    /// The largest width for each height of a stretched glyph.
    var ratio: CGFloat?
    /// Parts of the face's width and height.
    var left: CGFloat = 0, right: CGFloat = 0, top: CGFloat = 0, bottom: CGFloat = 0
    /// The glyph inside the box of its scale group. The group keeps related icons at one size.
    var part = CGRect(x: 0, y: 0, width: 1, height: 1)

    static let none = GlyphConstraint()
    static let emoji = GlyphConstraint(size: .cover, horizontal: .center, vertical: .center, left: 0.025, right: 0.025)

    /// The rule for the character of a cell. A symbol without an icon rule only has to fit.
    static func of(_ scalar: UInt32) -> GlyphConstraint {
        icon(scalar) ?? (CellSymbols.contains(scalar) ? GlyphConstraint(size: .fit) : .none)
    }

    private static let icons = iconRules.map { row in
        GlyphConstraint(size: Size(rawValue: Int(row[0]))!, horizontal: Align(rawValue: Int(row[1]))!,
                        vertical: Align(rawValue: Int(row[2]))!, height: Height(rawValue: Int(row[3]))!,
                        maximumCells: Int(row[4]), ratio: row[5] == 0 ? nil : row[5],
                        left: row[6], right: row[7], top: row[8], bottom: row[9],
                        part: CGRect(x: row[12], y: row[13], width: row[10], height: row[11]))
    }

    private static func icon(_ scalar: UInt32) -> GlyphConstraint? {
        var low = 0, high = iconRanges.count
        while low < high {
            let middle = (low + high) / 2, range = iconRanges[middle]
            if scalar < range.first {
                high = middle
            } else if scalar > range.last {
                low = middle + 1
            } else {
                return icons[range.rule]
            }
        }
        return nil
    }

    /// `glyph` and the result are in pixels from the bottom left of the cell.
    func apply(_ glyph: CGRect, grid: PhysicalFont, cells: Int) -> CGRect {
        guard size != .none || horizontal != .none || vertical != .none else { return glyph }
        var face = Face(grid), rule = self
        if size == .stretch {
            // Stretched glyphs meet at the cell edges, so they follow the cell and not the face.
            face.width = CGFloat(grid.width)
            face.height = CGFloat(grid.height)
            face.y = 0
            (rule.left, rule.right, rule.top, rule.bottom) = (max(0, left), max(0, right), max(0, top), max(0, bottom))
        }
        // The patcher that made these icons never stretches one over two cells of a wide face.
        let alone = size == .stretch && grid.advance > 0.9 * grid.faceHeight
        return rule.fitted(glyph, face, cells: alone ? 1 : min(maximumCells, cells))
    }

    private struct Face {
        var width, height, y: CGFloat
        let cell, icon, iconAlone: CGFloat

        init(_ grid: PhysicalFont) {
            (width, height, y, cell) = (grid.advance, grid.faceHeight, grid.faceY, CGFloat(grid.width))
            (icon, iconAlone) = (grid.grid.iconHeight, grid.grid.iconHeightAlone)
        }
    }

    private func fitted(_ glyph: CGRect, _ face: Face, cells: Int) -> CGRect {
        var group = CGRect(x: 0, y: 0, width: glyph.width / part.width, height: glyph.height / part.height)
        group.origin = CGPoint(x: glyph.minX - group.width * part.minX, y: glyph.minY - group.height * part.minY)
        let scale = factors(group.size, face, cells: cells), center = CGPoint(x: group.midX, y: group.midY)
        group.size = CGSize(width: group.width * scale.width, height: group.height * scale.height)
        group.origin = CGPoint(x: center.x - group.width / 2, y: center.y - group.height / 2)
        group.origin = CGPoint(x: alignedX(group, face, cells: cells), y: alignedY(group, face))
        return CGRect(x: group.minX + group.width * part.minX, y: group.minY + group.height * part.minY,
                      width: scale.width * glyph.width, height: scale.height * glyph.height)
    }

    private func factors(_ group: CGSize, _ face: Face, cells: Int) -> CGSize {
        if size == .none { return CGSize(width: 1, height: 1) }
        let space = height == .cell ? face.height : cells > 1 ? face.icon : face.iconAlone
        var x = (CGFloat(cells) - left - right) * face.width / group.width
        var y = (1 - bottom - top) * space / group.height
        switch size {
        case .none, .stretch: break
        case .fit: (x, y) = (min(1, x, y), min(1, x, y))
        case .cover: (x, y) = (min(x, y), min(x, y))
        case .fitOrCoverOneCell:
            y = min(x, y)
            // An icon with room for two cells keeps the size that it has in one.
            if cells > 1, y > 1 { y = max(1, factors(group, face, cells: 1).height) }
            x = y
        }
        if let ratio, group.width * x > group.height * y * ratio { x = group.height * y * ratio / group.width }
        return CGSize(width: x, height: y)
    }

    private func alignedY(_ group: CGRect, _ face: Face) -> CGFloat {
        if size == .none, vertical == .none { return group.minY }
        let start = face.y + bottom * face.height
        let end = face.y + face.height - group.height - top * face.height
        switch vertical {
        case .none: return end < start ? (start + end) / 2 : max(start, min(group.minY, end))
        case .start: return start
        case .end: return end
        case .center, .centerOneCell: return (start + end) / 2
        }
    }

    private func alignedX(_ group: CGRect, _ face: Face, cells: Int) -> CGFloat {
        if size == .none, horizontal == .none { return group.minX }
        let start = left * face.width, room = face.width - group.width - right * face.width
        let end = room + CGFloat(cells - 1) * face.cell
        switch horizontal {
        case .none: return max(start, min(group.minX, end))
        case .start: return start
        case .end: return max(start, end)
        case .center: return max(start, (start + end) / 2)
        case .centerOneCell: return max(start, (start + room) / 2)
        }
    }
}
