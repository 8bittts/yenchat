// Derived from Ghostty under the MIT notice in Sprite.swift: draw/symbols_for_legacy_computing_supplement.zig.

extension SpriteCanvas {
    /// The octants 1CD00-1CDE5 follow the binary order without the patterns that older characters have.
    private static let octants: [UInt8] = {
        let older: Set<UInt8> = [0, 1, 2, 3, 5, 10, 15, 20, 40, 63, 64, 80, 85, 90, 95, 128,
                                 160, 165, 170, 175, 192, 240, 245, 250, 252, 255]
        return (0...255).filter { !older.contains($0) }
    }()
    /// Columns and rows in quarters of the cell for the bars 1CEA0-1CEAF.
    private static let quarters: [(Range<Int>, Range<Int>)] = [
        (2..<4, 3..<4), (1..<4, 3..<4), (0..<3, 3..<4), (0..<2, 3..<4),
        (0..<1, 2..<4), (0..<1, 1..<4), (0..<1, 0..<3), (0..<1, 0..<2),
        (0..<2, 0..<1), (0..<3, 0..<1), (1..<4, 0..<1), (2..<4, 0..<1),
        (3..<4, 0..<2), (3..<4, 0..<3), (3..<4, 1..<4), (3..<4, 2..<4),
    ]

    mutating func supplement(_ code: UInt32) {
        let i = Int(code & 0xF), w = width, h = height
        switch code {
        case 0x1CC1B, 0x1CC1C:
            strokes("─")
            box(w - light, code == 0x1CC1B ? 0 : h / 2, w, code == 0x1CC1B ? h / 2 : h)
        case 0x1CC1D:
            box(0, 0, w, light)
            box(0, 0, light, h / 2)
        case 0x1CC1E:
            box(0, h - light, w, h)
            box(0, h / 2, light, h)
        case 0x1CC21...0x1CC2F: separated(UInt8(i), rows: 2)
        case 0x1CC30...0x1CC3F: arcPiece(i)
        case 0x1CD00...0x1CDE5: blocks(Self.octants[Int(code - 0x1CD00)], rows: 4)
        case 0x1CE00:
            disc(0, 1, filled: false)
            disc(2, 1, filled: false)
        case 0x1CE01:
            disc(1, 0, filled: false)
            disc(1, 2, filled: false)
        case 0x1CE0B, 0x1CE0C:
            let x: Double = code == 0x1CE0B ? 0 : 1
            quarter(at: P(x, 0), radii: P(1, 0.5), right: x == 1, below: false)
            quarter(at: P(x, 0), radii: P(1, 0.5), right: x == 1, below: true)
        case 0x1CE16...0x1CE19:
            strokes("│")
            let top = i % 2 == 0 ? 0 : h - light
            box(i < 8 ? w / 2 : 0, top, i < 8 ? w : w / 2, top + light)
        case 0x1CE51...0x1CE8F: separated(UInt8(code - 0x1CE50), rows: 3)
        case 0x1CE90...0x1CE9F: fill(i % 4..<i % 4 + 1, of: 4, i / 4..<i / 4 + 1, of: 4)
        default: fill(Self.quarters[i].0, of: 4, Self.quarters[i].1, of: 4)
        }
    }

    /// Blocks with a gap around each. Bits run from the top left, row by row.
    private mutating func separated(_ bits: UInt8, rows: Int) {
        let gap = max(1, width / 12)
        let gapX = 2 * gap + width % 2, gapY = 2 * gap + (rows == 2 ? height % 2 : height % 3 / 2)
        let w = (width - 2 * gap - gapX) / 2, inner = height - 2 * gap - (rows - 1) * gapY, h = inner / rows
        guard w > 0, h > 0 else { return }
        // The middle row of three takes the pixels that do not divide.
        let tall = rows == 3 ? inner - 2 * h : h
        for i in 0..<(2 * rows) where bits & 1 << i != 0 {
            let row = i / 2, x = gap + i % 2 * (w + gapX), y = gap + row * (h + gapY) + (row == 2 ? tall - h : 0)
            box(x, y, x + w, y + (row == 1 ? tall : h))
        }
    }

    /// Four rows of four cells hold a large ellipse. The middle four cells hold a small one instead.
    private mutating func arcPiece(_ i: Int) {
        let x = i % 4, y = i / 4
        if (1...2).contains(x), (1...2).contains(y) {
            quarter(at: P(Double(x - 1), Double(y - 1)), radii: P(1, 1), right: x == 2, below: y == 2)
        } else {
            quarter(at: P(Double(x), Double(y)), radii: P(2, 2), right: x > 1, below: y > 1)
        }
    }

    /// A quarter of the ellipse with these radii, in cells, seen from the cell at `cell`.
    private mutating func quarter(at cell: P, radii: P, right: Bool, below: Bool) {
        let radius = radii * size, offset = cell * size, c = (2.0.squareRoot() - 1) * 4 / 3
        let half = stroke / 2, side = P(right ? 1 : -1, below ? 1 : -1)
        let edge = P(right ? radius.x * 2 - half : half, below ? radius.y * 2 - half : half) - offset
        let middle = radius - offset, bend = middle + side * c * radius
        // The engine starts the lower quarters at the side of the ellipse and the upper ones at the top.
        let start = below ? P(edge.x, middle.y) : P(middle.x, edge.y)
        let first = below ? P(edge.x, bend.y) : P(bend.x, edge.y)
        let second = below ? P(bend.x, edge.y) : P(edge.x, bend.y)
        let end = below ? P(middle.x, edge.y) : P(edge.x, middle.y)
        var curve = path(start.x, start.y)
        curve.curve(first.x, first.y, second.x, second.y, end.x, end.y)
        draw(curve)
        clip()
    }
}
