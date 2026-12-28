// Derived from Ghostty under the MIT notice in Sprite.swift: draw/symbols_for_legacy_computing.zig.

extension SpriteCanvas {
    /// The corners of each smooth mosaic 1FB3C-1FB67. Bits run counterclockwise from the top left:
    /// four down the left edge, the bottom middle, four up the right edge, the top middle.
    private static let mosaics: [UInt16] = [
        0x01C, 0x02C, 0x01A, 0x02A, 0x019, 0x32A, 0x12A, 0x32C, 0x12C, 0x328, 0x0AC, // 🬼
        0x070, 0x068, 0x0B0, 0x0A8, 0x130, 0x2A9, 0x0A9, 0x269, 0x069, 0x229, 0x06A, // 🭇
        0x135, 0x125, 0x133, 0x123, 0x131, 0x203, 0x103, 0x205, 0x105, 0x209, 0x185, // 🭒
        0x159, 0x149, 0x199, 0x189, 0x119, 0x380, 0x181, 0x340, 0x141, 0x320, 0x143, // 🭝
    ]
    /// Corners cut by a diagonal, for 1FBA0-1FBAE: top left 1, top right 2, bottom left 4, bottom right 8.
    private static let cuts: [UInt8] = [1, 2, 4, 8, 5, 10, 12, 3, 9, 6, 14, 13, 11, 7, 15]
    /// Points in half cells joined by the lines 1FBD0-1FBDF.
    private static let diagonals: [[(Double, Double)]] = [
        [(2, 1), (0, 2)], [(2, 0), (0, 1)], [(0, 0), (2, 1)], [(0, 1), (2, 2)], // 🯐
        [(0, 0), (1, 2)], [(1, 0), (2, 2)], [(2, 0), (1, 2)], [(1, 0), (0, 2)], // 🯔
        [(0, 0), (1, 1), (2, 0)], [(2, 0), (1, 1), (2, 2)], // 🯘
        [(0, 2), (1, 1), (2, 2)], [(0, 0), (1, 1), (0, 2)], // 🯚
        [(0, 0), (1, 2), (2, 0)], [(2, 0), (0, 1), (2, 2)], // 🯜
        [(0, 2), (1, 0), (2, 2)], [(0, 0), (2, 1), (0, 2)], // 🯞
    ]

    mutating func legacy(_ code: UInt32) {
        let i = Int(code & 0xF)
        switch code {
        case 0x1FB00...0x1FB3B: // The two half blocks are missing from the binary order.
            let index = code - 0x1FB00
            blocks(UInt8(index + index / 0x14 + 1), rows: 3)
        case 0x1FB3C...0x1FB67: fill(mosaic(Self.mosaics[Int(code - 0x1FB3C)]))
        case 0x1FB68...0x1FB6F:
            wedge(i % 4)
            if code < 0x1FB6C { invert() }
        case 0x1FB70...0x1FB75: fill(i + 1..<i + 2, of: 8, 0..<1, of: 1)
        case 0x1FB76...0x1FB7B: level(i - 5)
        case 0x1FB7C...0x1FB97: bars(code)
        case 0x1FB98, 0x1FB99: hatch(descending: code == 0x1FB98)
        case 0x1FB9A, 0x1FB9B:
            wedge(code == 0x1FB9A ? 1 : 0)
            wedge(code == 0x1FB9A ? 3 : 2)
        case 0x1FB9C...0x1FB9F: fill(triangle([.topLeft, .topRight, .bottomRight, .bottomLeft][i - 12]), 0x80)
        case 0x1FBA0...0x1FBAE: cut(Self.cuts[i])
        case 0x1FBAF: strokes("╂")
        case 0x1FBBD...0x1FBBF:
            if i == 13 {
                diagonals(rising: true, falling: true)
            } else {
                cut(i == 14 ? 8 : 15)
            }
            invert()
        case 0x1FBCE, 0x1FBCF: block(i == 14 ? 2.0 / 3 : 1.0 / 3, 1)
        case 0x1FBD0...0x1FBDF:
            let points = Self.diagonals[i].map { P($0.0, $0.1) * size / 2 }
            for (a, b) in zip(points, points.dropFirst()) { line(a, b) }
        case 0x1FBE4...0x1FBE7: block(0.5, 0.5, x: [1, 1, 0, 2][i - 4], y: [0, 2, 1, 1][i - 4])
        default: // Circles around the edge middles, hollow then filled, and around the corners.
            let (x, y) = [(1, 0), (2, 1), (1, 2), (0, 1), (2, 0), (0, 2), (2, 2), (0, 0)][i < 4 ? i : i - 8]
            disc(x, y, filled: i > 3)
        }
    }

    private mutating func bars(_ code: UInt32) {
        switch code {
        case 0x1FB7C...0x1FB7F:
            block(0.125, 1, x: code < 0x1FB7E ? 0 : 2)
            block(1, 0.125, y: code == 0x1FB7C || code == 0x1FB7F ? 2 : 0)
        case 0x1FB80:
            block(1, 0.125)
            block(1, 0.125, y: 2)
        case 0x1FB81: for eighth in [0, 2, 4, 7] { level(eighth) }
        case 0x1FB82...0x1FB86: block(1, [0.25, 0.375, 0.625, 0.75, 0.875][Int(code - 0x1FB82)])
        case 0x1FB87...0x1FB8B: block([0.25, 0.375, 0.625, 0.75, 0.875][Int(code - 0x1FB87)], 1, x: 2)
        case 0x1FB8C, 0x1FB8D: block(0.5, 1, x: code == 0x1FB8C ? 0 : 2, 0x80)
        case 0x1FB8E, 0x1FB8F: block(1, 0.5, y: code == 0x1FB8E ? 0 : 2, 0x80)
        case 0x1FB90...0x1FB92, 0x1FB94:
            block(1, 1, 0x80)
            if code == 0x1FB91 { block(1, 0.5) }
            if code == 0x1FB92 { block(1, 0.5, y: 2) }
            if code == 0x1FB94 { block(0.5, 1, x: 2) }
        case 0x1FB95, 0x1FB96: checkerboard(odd: code == 0x1FB96)
        case 0x1FB97:
            box(0, height / 4, width, height / 2)
            box(0, 3 * height / 4, width, height)
        default: break // 1FB93 has no character.
        }
    }

    private mutating func level(_ eighth: Int) { fill(0..<1, of: 1, eighth..<eighth + 1, of: 8) }

    mutating func strokes(_ box: String) {
        for s in GlyphPage.boxStrokes(box, width: width, height: height, light: light) ?? [] {
            self.box(Int(s.minX), Int(s.minY), Int(s.maxX), Int(s.maxY))
        }
    }

    private func mosaic(_ bits: UInt16) -> SpritePath {
        let third = size.y * (1.0 / 3), twoThirds = size.y * (2.0 / 3), half = size.x / 2, w = size.x, h = size.y
        let corners = [P.zero, P(0, third), P(0, twoThirds), P(0, h), P(half, h),
                       size, P(w, twoThirds), P(w, third), P(w, 0), P(half, 0)]
        return polygon(corners.enumerated().filter { bits & 1 << $0.offset != 0 }.map(\.element))
    }

    /// A triangle from the middle to one edge: left, top, right, bottom.
    private mutating func wedge(_ edge: Int) {
        let middle = P((size.x / 2).rounded(), (size.y / 2).rounded())
        let corners = [P.zero, P(size.x, 0), size, P(0, size.y)]
        fill(polygon([middle, corners[edge], corners[(edge + 3) % 4]]))
    }

    private mutating func hatch(descending: Bool) {
        let count = width / (2 * light)
        guard count > 0 else { return }
        let step = (size.x / Double(count)).rounded()
        for i in -count...count {
            let x = Double(i) * step
            line(P(descending ? x : size.x + x, 0), P(descending ? size.x + x : x, size.y))
        }
        clip()
    }

    private mutating func cut(_ corners: UInt8) {
        let x = Double((width + 1) / 2), y = Double((height + 1) / 2)
        for i in 0..<4 where corners & 1 << i != 0 {
            line(P(x, i < 2 ? 0 : size.y), P(i % 2 == 0 ? 0 : size.x, y))
        }
    }

    private mutating func checkerboard(odd: Bool) {
        let lines = Int((4 * (size.y / size.x)).rounded())
        for y in 0..<lines {
            for x in 0..<4 where (x + y) % 2 == (odd ? 1 : 0) {
                box(width * x / 4, height * y / lines, width * (x + 1) / 4, height * (y + 1) / lines)
            }
        }
    }

    /// A circle as wide as the shorter side, centered at a point in half cells.
    mutating func disc(_ x: Int, _ y: Int, filled: Bool) {
        let center = P(Double(x), Double(y)) * size / 2, radius = min(size.x, size.y) / 2
        if filled {
            fill(circle(center.x, center.y, radius))
        } else {
            draw(circle(center.x, center.y, radius - stroke / 2))
        }
        clip()
    }
}
