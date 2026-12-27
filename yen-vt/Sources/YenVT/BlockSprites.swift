// Derived from Ghostty under the MIT notice in Sprite.swift: draw/block.zig, braille.zig, geometric_shapes.zig.

extension SpriteCanvas {
    enum Corner { case topLeft, topRight, bottomLeft, bottomRight }

    /// A part of the cell that keeps to one edge (0 or 2) or the middle (1) of each axis.
    mutating func block(_ wide: Double, _ tall: Double, x: Int = 0, y: Int = 0, _ shade: UInt8 = 255) {
        let w = Int((size.x * wide).rounded()), h = Int((size.y * tall).rounded())
        let left = (width - w) * x / 2, top = (height - h) * y / 2
        box(left, top, left + w, top + h, shade)
    }

    /// Bits from the top left, row by row.
    mutating func blocks(_ bits: UInt8, rows: Int) {
        for i in 0..<(2 * rows) where bits & 1 << i != 0 { fill(i % 2..<i % 2 + 1, of: 2, i / 2..<i / 2 + 1, of: rows) }
    }

    mutating func block(_ code: UInt32) {
        let eighths = Double(code & 0xF) / 8
        switch code {
        case 0x2580: block(1, 0.5) // ▀
        case 0x2581...0x2588: block(1, eighths, y: 2) // ▁▂▃▄▅▆▇█
        case 0x2589...0x258F: block(2 - eighths, 1) // ▉▊▋▌▍▎▏
        case 0x2590: block(0.5, 1, x: 2) // ▐
        case 0x2591...0x2593: block(1, 1, UInt8(code - 0x2590) * 0x40) // ░▒▓
        case 0x2594: block(1, 0.125) // ▔
        case 0x2595: block(0.125, 1, x: 2) // ▕
        default: // ▖▗▘▙▚▛▜▝▞▟
            blocks([4, 8, 1, 13, 9, 7, 11, 2, 6, 14][Int(code - 0x2596)], rows: 2)
        }
    }

    func triangle(_ corner: Corner) -> SpritePath {
        let a = P.zero, b = P(size.x, 0), c = P(0, size.y), d = size
        switch corner {
        case .topLeft: return polygon([a, c, b])
        case .topRight: return polygon([a, d, b])
        case .bottomLeft: return polygon([a, c, d])
        case .bottomRight: return polygon([c, d, b])
        }
    }

    mutating func cornerTriangle(_ code: UInt32) {
        if code < 0x25F8 { // ◢◣◤◥
            fill(triangle([.bottomRight, .bottomLeft, .topLeft, .topRight][Int(code - 0x25E2)]))
        } else { // ◸◹◺◿
            let corner: Corner = code == 0x25FF ? .bottomRight : [.topLeft, .topRight, .bottomLeft][Int(code - 0x25F8)]
            draw(triangle(corner).inset(stroke / 2))
        }
    }

    mutating func braille(_ dots: UInt8) {
        let (x, y, side) = brailleGrid()
        // The low six bits run down the two columns. The last two are the bottom row.
        let cells = [(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2), (0, 3), (1, 3)]
        for (bit, cell) in cells.enumerated() where dots & 1 << bit != 0 {
            let left = x.margin + cell.0 * (side + x.gap), top = y.margin + cell.1 * (side + y.gap)
            box(left, top, left + side, top + side)
        }
    }

    /// Pixels left over by the even split go to the dots, margins and gaps in the engine's order.
    private func brailleGrid() -> (x: (margin: Int, gap: Int), y: (margin: Int, gap: Int), side: Int) {
        var side = min(width / 4, height / 8)
        var x = (margin: width / 8, gap: width / 4), y = (margin: height / 16, gap: height / 8)
        var spareX = width - 2 * x.margin - x.gap - 2 * side
        var spareY = height - 2 * y.margin - 3 * y.gap - 4 * side
        func take(_ value: inout Int, _ spare: inout Int, _ cost: Int, if allowed: Bool = true) {
            guard allowed, spare >= cost else { return }
            value += 1
            spare -= cost
        }
        func grow(if allowed: Bool = true) {
            guard allowed, spareX >= 2, spareY >= 4 else { return }
            side += 1
            spareX -= 2
            spareY -= 4
        }
        grow(if: side == 0)
        take(&x.margin, &spareX, 2, if: x.margin == 0)
        take(&y.margin, &spareY, 2, if: y.margin == 0)
        take(&x.gap, &spareX, 1)
        take(&y.gap, &spareY, 3)
        take(&x.margin, &spareX, 2)
        take(&y.margin, &spareY, 2)
        grow()
        return (x, y, side)
    }
}
