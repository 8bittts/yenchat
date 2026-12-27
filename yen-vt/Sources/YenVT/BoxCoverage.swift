enum BoxCoverage {
    // Coordinates are in quarter pixels. Round each directed crossing before filling spans.
    static func mask(_ polygon: [SIMD2<Double>], pitch: Int, rows: Int) -> [UInt8] {
        var hits = [UInt8](repeating: 0, count: pitch * rows)
        for row in 0..<(4 * rows) {
            let y = Double(row) + 0.5
            var events = [(Int, Int)]()
            var prev = polygon.last!
            for next in polygon {
                let down = next.y > prev.y
                let (top, bottom) = down ? (prev, next) : (next, prev)
                if top.y < y && y <= bottom.y {
                    let slope = (bottom.x - top.x) / (bottom.y - top.y)
                    let x = top.x + slope * (y - top.y)
                    events.append((Int(x.rounded()), down ? 1 : -1))
                }
                prev = next
            }
            var winding = 0, left = 0
            for (x, delta) in events.sorted(by: { $0.0 < $1.0 }) {
                let right = min(max(x, 0), 4 * pitch)
                if winding != 0 {
                    for col in left..<right { hits[row / 4 * pitch + col / 4] += 1 }
                }
                winding += delta
                left = right
            }
            precondition(winding == 0)
        }
        return hits.map { UInt8(max(0, Int($0) * 16 - 1)) }
    }
}
