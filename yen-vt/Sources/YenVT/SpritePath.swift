import Darwin

/// A flattened path. Curves become chords within a tenth of a pixel.
struct SpritePath {
    typealias P = SIMD2<Double>

    private let origin: P
    private(set) var points: [P]
    /// Whether the segment that ends at a point came from a curve. The join before it is then round.
    private var curved = [false]
    var closed = false

    init(_ start: P, origin: P) {
        self.origin = origin
        points = [start + origin]
    }

    private mutating func append(_ point: P, curved: Bool) {
        guard point != points.last else { return }
        points.append(point)
        self.curved.append(curved)
    }

    mutating func line(_ x: Double, _ y: Double) { append(P(x, y) + origin, curved: false) }

    mutating func curve(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double, _ x: Double, _ y: Double) {
        guard let start = points.last else { return }
        flatten(start, P(x1, y1) + origin, P(x2, y2) + origin, P(x, y) + origin)
    }

    private mutating func flatten(_ a: P, _ b: P, _ c: P, _ d: P) {
        let chord = d - a, span = Self.dot(chord, chord)
        // Squared distance from a point to the nearest point of the chord.
        func distance(_ point: P) -> Double {
            let along = span == 0 ? 0 : min(max(Self.dot(point - a, chord) / span, 0), 1)
            let gap = point - (a + along * chord)
            return Self.dot(gap, gap)
        }
        if max(distance(b), distance(c)) < 0.01 { return append(d, curved: true) }
        func middle(_ p: P, _ q: P) -> P { p + (q - p) / 2 }
        let ab = middle(a, b), bc = middle(b, c), cd = middle(c, d)
        let left = middle(ab, bc), right = middle(bc, cd), center = middle(left, right)
        flatten(a, ab, left, center)
        flatten(center, right, cd, d)
    }

    private static func dot(_ a: P, _ b: P) -> Double { a.x * b.x + a.y * b.y }
    private static func cross(_ a: P, _ b: P) -> Double { a.x * b.y - a.y * b.x }
    /// Unit direction of travel. An axis stays exact.
    private static func unit(_ v: P) -> P { v / hypot(v.x, v.y) }
    private static func normal(_ v: P) -> P { P(-v.y, v.x) }
    /// The side of the turn between two directions: 1 right, -1 left, 0 when they agree to the last bit.
    private static func turn(_ a: P, _ b: P) -> Double {
        let sine = cross(a, b)
        if abs(sine) > 0x1p-50 { return sine > 0 ? 1 : -1 }
        return dot(a, b) > 0 ? 0 : 1
    }

    /// Where the line through `a` along `u` crosses the line through `b` along `v`.
    private static func meet(_ a: P, _ u: P, _ b: P, _ v: P) -> P { a + u * (cross(b - a, v) / cross(u, v)) }

    /// The tip of a miter: the tangents of a circle at two points meet at the inverse of the chord's middle.
    private static func tip(_ from: P, _ to: P) -> P {
        let middle = (from + to) / 2
        return middle * (dot(from, from) / dot(middle, middle))
    }

    /// The contour of a butt-capped stroke with miter joins, round inside a curve.
    func outline(width: Double) -> [P] {
        guard points.count > 1 else { return [] }
        var sides = StrokeSides(half: width / 2)
        let last = points.count - 1
        for i in 1..<max(last, 1) { sides.join(points[i - 1], points[i], points[i + 1], round: curved[i + 1]) }
        if closed {
            if points[last] == points[0] {
                sides.join(points[last - 1], points[0], points[1], round: false)
            } else {
                sides.join(points[last - 1], points[last], points[0], round: false)
                sides.join(points[last], points[0], points[1], round: false)
            }
            return sides.ring
        }
        let start = Self.normal(Self.unit(points[1] - points[0])) * (width / 2)
        let end = Self.normal(Self.unit(points[last] - points[last - 1])) * (width / 2)
        return [points[0] - start] + sides.left + [points[last] - end, points[last] + end]
            + sides.right.reversed() + [points[0] + start]
    }

    /// Moves a convex path toward its inner side.
    func inset(_ distance: Double) -> SpritePath {
        var corners = points
        if closed, corners.last == corners.first { corners.removeLast() }
        var legs = [(from: P, to: P, unit: P)]()
        for i in 0..<(closed ? corners.count : corners.count - 1) {
            let next = corners[(i + 1) % corners.count], direction = Self.unit(next - corners[i])
            if let old = legs.last, Self.turn(old.unit, direction) == 0 {
                legs[legs.count - 1].to = next
            } else {
                legs.append((corners[i], next, direction))
            }
        }
        let side: Double = legs.count > 1 && Self.turn(legs[0].unit, legs[1].unit) < 0 ? -distance : distance
        func corner(_ a: P, _ b: P, at point: P) -> P {
            Self.meet(point + Self.normal(a) * side, a, point + Self.normal(b) * side, b)
        }
        var moved = [P]()
        if closed, let last = legs.last {
            moved.append(corner(last.unit, legs[0].unit, at: legs[0].from))
        } else {
            moved.append(legs[0].from + Self.normal(legs[0].unit) * side)
        }
        for (a, b) in zip(legs, legs.dropFirst()) { moved.append(corner(a.unit, b.unit, at: b.from)) }
        if !closed, let last = legs.last { moved.append(last.to + Self.normal(last.unit) * side) }
        var result = SpritePath(moved[0], origin: .zero)
        for point in moved.dropFirst() { result.append(point, curved: false) }
        result.closed = closed
        return result
    }

    /// The two edges of a stroke in the direction of travel.
    private struct StrokeSides {
        let half: Double
        var left = [P](), right = [P]()

        /// Two closed contours joined by a line that is walked both ways and so covers nothing.
        var ring: [P] {
            guard let a = left.first, let b = right.last else { return [] }
            return left + [a] + right.reversed() + [b]
        }

        mutating func join(_ a: P, _ b: P, _ c: P, round: Bool) {
            let u = unit(b - a), v = unit(c - b), side = turn(u, v)
            guard side != 0 else {
                left.append(b - normal(u) * half)
                right.append(b + normal(u) * half)
                return
            }
            // The outer edge is on the left of a turn to the right.
            let from = normal(u) * -side * half, to = normal(v) * -side * half
            var outer = [b + from]
            if round {
                outer += arc(from, u, v, right: side > 0).map { b + $0 }
                outer.append(b + to)
            } else if 1 + dot(u, v) >= 0.02 {
                outer = [b + tip(from, to)]
            } else {
                outer.append(b + to)
            }
            let inner = [b - from, b, b - to]
            left += side > 0 ? outer : inner
            right += side > 0 ? inner : outer
        }

        /// The vertices of the round pen between two edges. The pen has an even number of vertices.
        /// A right turn drops the vertex nearest to each edge. A left turn keeps both.
        private func arc(_ from: P, _ u: P, _ v: P, right: Bool) -> [P] {
            let count = 2 * (Double.pi / acos(1 - 0.1 / half)).rounded(.up)
            let step = 2 * Double.pi / count
            let angle = (right ? 1 : -1) * abs(atan2(cross(u, v), dot(u, v)))
            let start = atan2(from.y, from.x) / step, end = start + angle / step
            let first = Int(start.rounded()), last = Int(end.rounded())
            guard first != last else { return [] }
            let steps = right ? Array(stride(from: first + 1, to: last, by: 1))
                : Array(stride(from: first, through: last, by: -1))
            return steps.map { P(cos(Double($0) * step), sin(Double($0) * step)) * half }
        }
    }
}
