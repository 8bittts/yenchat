// Derived from Ghostty under the MIT notice in Sprite.swift: draw/powerline.zig and the diagonals of draw/box.zig.

extension SpriteCanvas {
    mutating func powerline(_ code: UInt32) {
        let w = size.x, h = size.y
        switch code {
        case 0xE0B0: fill(polygon([.zero, P(w, h / 2), P(0, h)]))
        case 0xE0B1, 0xE0B3:
            var arrow = path(0, 0)
            arrow.line(w, h / 2)
            arrow.line(0, h)
            draw(arrow)
        case 0xE0B2: fill(polygon([P(w, 0), P(0, h / 2), P(w, h)]))
        case 0xE0B4, 0xE0B6: fill(halfCircle(from: 0))
        case 0xE0B5, 0xE0B7: draw(halfCircle(from: 1).inset(stroke / 2))
        case 0xE0B8: fill(triangle(.bottomLeft))
        case 0xE0BA: fill(polygon([P(w, 0), size, P(0, h)]))
        case 0xE0BC: fill(polygon([.zero, P(w, 0), P(0, h)]))
        case 0xE0BE: fill(polygon([.zero, P(w, 0), size]))
        case 0xE0B9, 0xE0BF: diagonals(rising: false, falling: true)
        case 0xE0BB, 0xE0BD: diagonals(rising: true, falling: false)
        default: // E0D2 and E0D4
            for (edge, middle) in [(0, h / 2 - stroke / 2), (h, h / 2 + stroke / 2)] {
                fill(polygon([P(0, edge), P(w, edge), P(w / 2, middle), P(0, middle)]))
            }
        }
        if [0xE0B3, 0xE0B6, 0xE0B7, 0xE0D4].contains(code) { mirror() }
    }

    /// The right half of a pill. A short level lead keeps the ends of a stroke square.
    private func halfCircle(from lead: Double) -> SpritePath {
        let h = size.y, radius = min(size.x, h / 2), c = radius * (2.0.squareRoot() - 1) * 4 / 3
        var shape = path(0, 0)
        shape.line(lead, 0)
        shape.curve(c, 0, radius, radius - c, radius, radius)
        shape.line(radius, h - radius)
        shape.curve(radius, h - radius + c, c, h, lead, h)
        shape.line(0, h)
        shape.closed = lead == 0
        return shape
    }

    /// The ends pass the corners by half a pixel at the slope of the cell.
    mutating func diagonals(rising: Bool, falling: Bool) {
        let extra = size / (2 * max(size.x, size.y)), far = size + extra
        if rising { line(P(far.x, -extra.y), P(-extra.x, far.y)) }
        if falling { line(P.zero - extra, far) }
    }
}
