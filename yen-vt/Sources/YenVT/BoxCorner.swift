import Darwin

// Quarter-cell padding preserves the half-pixel spill on asymmetric cells.
enum BoxCorner {
    private typealias P = SIMD2<Double>
    private static func cross(_ a: P, _ b: P) -> Double { a.x * b.y - a.y * b.x }
    private static func length(_ v: P) -> Double { (v.x * v.x + v.y * v.y).squareRoot() }

    static func mask(_ code: UInt32, width w: Int, height h: Int, light t: Int) -> [UInt8]? {
        guard (0x256D...0x2570).contains(code), (1...128).contains(w), (1...128).contains(h),
              (1...min(w, h)).contains(t) else { return nil }
        let half = Double(t) / 2, r = Double(min(w, h)) / 2
        let center = P(Double((w - t) / 2), Double((h - t) / 2)) + P(repeating: half)
        let sign = P(code == 0x256D || code == 0x2570 ? 1 : -1, code <= 0x256E ? 1 : -1)
        let end = P(sign.x > 0 ? Double(w) - center.x : center.x,
                    sign.y > 0 ? Double(h) - center.y : center.y)
        var path = [P(0, end.y), P(0, r)]
        func flatten(_ a: P, _ b: P, _ c: P, _ d: P) {
            let chord = d - a
            if max(abs(cross(b - a, chord)), abs(cross(c - a, chord))) < 0.1 * length(chord) {
                path.append(d)
                return
            }
            let ab = (a + b) / 2, bc = (b + c) / 2, cd = (c + d) / 2
            let l = (ab + bc) / 2, u = (bc + cd) / 2, mid = (l + u) / 2
            flatten(a, ab, l, mid)
            flatten(mid, u, cd, d)
        }
        flatten(P(0, r), P(0, r / 4), P(r / 4, 0), P(r, 0))
        path.append(P(end.x, 0))
        let pitch = w + 2 * (w / 4), rows = h + 2 * (h / 4)
        let origin = center + P(Double(w / 4), Double(h / 4))
        let step = Double.pi / ceil(Double.pi / acos(1 - 0.1 / half))
        var outer = [P](), inner = [P]()
        var last: P?
        for (a, b) in zip(path, path.dropFirst()) where a != b {
            let dir = (b - a) / length(b - a)
            let n = P(dir.y, -dir.x) * half
            if let old = last {
                // The center can round half a pixel inside the radius. A short returning
                // segment then puts the outside of this join on the opposite contour.
                let reverse = cross(old, n) < 0
                if reverse { outer.append(a) } else { inner.append(a) }
                if a != P(r, 0) {
                    let start = atan2(-old.y, -old.x) / step
                    let end = atan2(-n.y, -n.x) / step
                    let lo = Int(start.rounded()), hi = Int(end.rounded())
                    // Only clockwise turns exclude both nearest pen vertices.
                    let skip = (sign.x == sign.y) != reverse ? 1 : 0
                    let direction = reverse ? -1 : 1
                    if lo != hi {
                        for i in stride(from: lo + direction * skip, through: hi - direction * skip, by: direction) {
                            let theta = Double(i) * step
                            let offset = P(cos(theta), sin(theta)) * half
                            if reverse { inner.append(a + offset) } else { outer.append(a - offset) }
                        }
                    }
                }
            }
            outer += [a + n, b + n]
            inner += [a - n, b - n]
            last = n
        }
        let polygon = (outer + inner.reversed()).map { (origin + $0 * sign) * 4 }
        return BoxCoverage.mask(polygon, pitch: pitch, rows: rows)
    }
}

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
