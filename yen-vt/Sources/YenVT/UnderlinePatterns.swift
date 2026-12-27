import Darwin

protocol UnderlineMask: AnyObject {
    var pitch: Int { get }
    var coverage: [UInt8] { get }
}

/// Two immutable coverage strips for one physical grid. Color belongs to each instance.
final class UnderlinePatterns: UnderlineMask {
    struct Strip {
        let top: Int
        let rows: Range<Int>
        let spill: Int
    }

    let pitch: Int
    let padding: Int
    let dots, dashes: Strip
    let coverage: [UInt8]

    init(_ font: PhysicalFont) throws {
        let w = font.width, h = font.height, pad = w / 4
        let thickness = font.underline.count
        let canvasWidth = w + 2 * pad
        let radius = sqrt(0.5) * Double(thickness)
        let y = min(Double(font.underline.lowerBound) + Double(thickness) / 2, Double(h + h / 4) - ceil(radius))
        let top = max(-(h / 4), Int(floor(y - ceil(radius))))
        let bottom = min(h + h / 4, Int(ceil(y + ceil(radius))))
        guard canvasWidth <= 4096, bottom - top + thickness <= 4096 else {
            throw VTError.host("Underline coverage exceeds texture dimensions")
        }

        let width = Double(w)
        let count = max(1, min(ceil(width / (4 * radius)), floor(width / (3 * radius)),
                               floor(width / (2 * radius + 1))))
        let step = width / count
        var x = step / 2
        var path = [Point]()
        for _ in 0..<Int(count) {
            Self.circle(center: Point(x, y), radius: radius, into: &path)
            x += step
        }
        let offset = Point(Double(pad), Double(-top))
        let mask = BoxCoverage.mask(path.map { ($0 + offset) * 4 }, pitch: canvasWidth, rows: bottom - top)
        guard let first = mask.firstIndex(where: { $0 != 0 }), let last = mask.lastIndex(where: { $0 != 0 }) else {
            throw VTError.host("Empty dotted underline")
        }

        // Overlapping antialiased dots need independent stamps, including both padded margins.
        let body = pad..<(pad + w)
        padding = mask.indices.contains { mask[$0] != 0 && !body.contains($0 % canvasWidth) } ? pad : 0
        pitch = w + 2 * padding
        let start = first / canvasWidth, end = last / canvasWidth + 1
        dots = Strip(top: top + start, rows: 0..<(end - start), spill: 0)
        var bytes = [UInt8]()
        bytes.reserveCapacity(pitch * (end - start + thickness))
        for row in start..<end {
            let left = row * canvasWidth + pad - padding
            bytes.append(contentsOf: mask[left..<(left + pitch)])
        }

        // The opaque dash in the right margin repeats a prefix of the next period.
        let dash = w / 3 + 1
        var line = [UInt8](repeating: 0, count: pitch)
        var spill = 0
        for x in stride(from: 0, through: w, by: 2 * dash) {
            let right = min(x + dash, w + pad)
            for i in (x + padding)..<min(right + padding, pitch) { line[i] = 255 }
            spill = max(spill, right - w)
        }
        for _ in font.underline { bytes.append(contentsOf: line) }
        let row = dots.rows.upperBound
        dashes = Strip(top: font.underline.lowerBound, rows: row..<(row + thickness), spill: padding == 0 ? spill : 0)
        coverage = bytes
    }

    typealias Point = SIMD2<Double>

    // The pinned arc fill uses cubic circular arcs and a 0.1-pixel tolerance before 4× scan conversion.
    private static func circle(center: Point, radius: Double, into path: inout [Point]) {
        var segmentsPerHalf = 1
        while true {
            let angle = Double.pi / (4 * Double(segmentsPerHalf))
            let error = 2 / 27.0 * pow(sin(angle), 6) / pow(cos(angle), 2)
            if radius * error < 0.1 { break }
            segmentsPerHalf += 1
        }
        let step = Double.pi / Double(segmentsPerHalf)
        let tangent = 4 / 3.0 * tan(step / 4)
        var start = Point(radius, 0)
        path.append(center + start)
        for i in 1...(2 * segmentsPerHalf) {
            let angle = step * Double(i)
            let end = Point(cos(angle), sin(angle)) * radius
            let b = center + start + Point(-start.y, start.x) * tangent
            let c = center + end + Point(end.y, -end.x) * tangent
            flatten(center + start, b, c, center + end, into: &path)
            start = end
        }
    }

    static func flatten(_ a: Point, _ b: Point, _ c: Point, _ d: Point, into path: inout [Point]) {
        let chord = d - a
        func cross(_ p: Point) -> Double { abs((p.x - a.x) * chord.y - (p.y - a.y) * chord.x) }
        if max(cross(b), cross(c)) < 0.1 * hypot(chord.x, chord.y) {
            path.append(d)
            return
        }
        let ab = a + (b - a) / 2, bc = b + (c - b) / 2, cd = c + (d - c) / 2
        let left = ab + (bc - ab) / 2, right = bc + (cd - bc) / 2
        let mid = left + (right - left) / 2
        flatten(a, ab, left, mid, into: &path)
        flatten(mid, right, cd, d, into: &path)
    }
}
