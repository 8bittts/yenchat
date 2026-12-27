// Derived from Ghostty under the MIT notice in Sprite.swift: draw/branch.zig and the arcs of draw/box.zig.

extension SpriteCanvas {
    private enum Edge: Int { case right, left, bottom, top }

    /// Strokes sit one pixel up or left when they cannot split the cell evenly.
    private var middle: (x: Int, y: Int) { (max(0, width - light) / 2, max(0, height - light) / 2) }
    mutating func levelLine() { box(0, middle.y, width, middle.y + light) }
    mutating func uprightLine() { box(middle.x, 0, middle.x + light, height) }

    /// Bits: ╭ 1, ╮ 2, ╯ 4, ╰ 8, a level line 16 and an upright line 32.
    private static let turns: [UInt8] = [
        1, 2, 8, 4, 40, 33, 9, 36, 34, 6, // F5D6
        18, 17, 3, 20, 24, 12, 44, 35, 22, 25, 37, 42, 21, 26, // F5E0
    ]
    /// Bits: up 1, right 2, down 4, left 8. Each symbol comes filled, then hollow.
    private static let arms: [UInt8] = [0, 2, 8, 10, 4, 1, 5, 6, 12, 3, 9, 7, 13, 14, 11, 15]

    mutating func branch(_ code: UInt32) {
        switch code {
        case 0xF5D0: levelLine()
        case 0xF5D1: uprightLine()
        case 0xF5D2...0xF5D5: Edge(rawValue: Int(code - 0xF5D2)).map { fade(to: $0) }
        case 0xF5D6...0xF5ED: turn(Self.turns[Int(code - 0xF5D6)])
        default: node(Self.arms[Int(code - 0xF5EE) / 2], filled: code % 2 == 0)
        }
    }

    private mutating func turn(_ bits: UInt8) {
        if bits & 16 != 0 { levelLine() }
        if bits & 32 != 0 { uprightLine() }
        for i in 0..<4 where bits & 1 << i != 0 { corner(i) }
    }

    /// ╭╮╯╰
    mutating func corner(_ index: Int) {
        let x = Double(middle.x) + stroke / 2, y = Double(middle.y) + stroke / 2
        let right = index == 0 || index == 3, below = index < 2
        let radius = min(size.x, size.y) / 2, dx = right ? radius : -radius, dy = below ? radius : -radius
        var arc = path(x, below ? size.y : 0)
        arc.line(x, y + dy)
        arc.curve(x, y + dy / 4, x + dx / 4, y, x + dx, y)
        arc.line(right ? size.x : 0, y)
        draw(arc)
    }

    private mutating func node(_ arms: UInt8, filled: Bool) {
        let half = stroke / 2, (x, y) = middle
        let center = P(Double(x) + half, Double(y) + half), far = size - center
        let radius = min(center.x, center.y, far.x, far.y)
        let near = (center - radius + half).rounded(.up), beyond = (center + radius - half).rounded(.down)
        if arms & 1 != 0 { box(x, 0, x + light, Int(near.y)) }
        if arms & 2 != 0 { box(Int(beyond.x), y, width, y + light) }
        if arms & 4 != 0 { box(x, Int(beyond.y), x + light, height) }
        if arms & 8 != 0 { box(0, y, Int(near.x), y + light) }
        if filled {
            fill(circle(center.x, center.y, radius))
        } else {
            draw(circle(center.x, center.y, radius - half))
        }
    }

    private mutating func fade(to edge: Edge) {
        let level = edge == .left || edge == .right, count = level ? width : height
        let rising = edge == .left || edge == .top
        let step = 255 / Double(count) * (rising ? 1 : -1)
        // The engine adds the step for each pixel. A product rounds some shades differently.
        var shade: Double = rising ? 0 : 255
        for i in 0..<count {
            let value = UInt8(min(255, max(0, shade.rounded())))
            if level {
                box(i, middle.y, i + 1, middle.y + light, value)
            } else {
                box(middle.x, i, middle.x + light, i + 1, value)
            }
            shade += step
        }
    }
}
