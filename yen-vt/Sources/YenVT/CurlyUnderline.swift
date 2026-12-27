import Darwin

/// One physical cell, including the caps shared with neighboring cells.
final class CurlyUnderline: UnderlineMask {
    private typealias Point = SIMD2<Double>
    let pitch, padding, top: Int
    let coverage: [UInt8]

    init(_ font: PhysicalFont) throws {
        let w = font.width, h = font.height, t = font.underline.count
        let width = Double(w), amplitude = width / .pi
        let radius = Double(t) / 2
        let peak = min(Double(font.underline.lowerBound), Double(h + h / 4 - t) - amplitude)
        let trough = peak + amplitude
        let first = max(-(h / 4), Int(floor(peak - radius)))
        let end = min(h + h / 4, Int(ceil(trough + radius)))
        guard w + 2 * (w / 4) <= 4096, (1...4096).contains(end - first) else {
            throw VTError.host("Underline coverage exceeds texture dimensions")
        }
        let pad = min(w / 4, (t + 1) / 2)
        let stride = w + 2 * pad
        let origin = Point(Double(w / 4), Double(h / 4))
        let half = width / 2, handle = half * 0.4
        let start = origin + Point(0, trough), center = origin + Point(half, peak)
        let finish = origin + Point(width, trough), dx = Point(handle, 0)
        var path = [start]
        UnderlinePatterns.flatten(start, start + dx, center - dx, center, into: &path)
        UnderlinePatterns.flatten(center, center + dx, finish - dx, finish, into: &path)
        let offset = Point(Double(pad), Double(-first)) - origin
        let polygon = Self.stroke(path, radius: radius).map { ($0 + offset) * 4 }
        let mask = BoxCoverage.mask(polygon, pitch: stride, rows: end - first)
        // Canvas.writeAtlas trims transparent margins before publishing the bearings.
        guard let lo = mask.firstIndex(where: { $0 != 0 }), let hi = mask.lastIndex(where: { $0 != 0 }) else {
            throw VTError.host("Empty curly underline")
        }
        let rows = (lo / stride)...(hi / stride)
        var left = 0, right = stride
        while rows.allSatisfy({ mask[$0 * stride + left] == 0 }) { left += 1 }
        while rows.allSatisfy({ mask[$0 * stride + right - 1] == 0 }) { right -= 1 }
        padding = pad - left
        pitch = right - left
        top = first + rows.lowerBound
        if pitch == stride && rows.count == end - first {
            coverage = mask
        } else {
            var trimmed = [UInt8]()
            trimmed.reserveCapacity(pitch * rows.count)
            for row in rows {
                let index = row * stride + left
                trimmed.append(contentsOf: mask[index..<(index + pitch)])
            }
            coverage = trimmed
        }
    }

    private static func stroke(_ path: [Point], radius: Double) -> [Point] {
        let steps = Int(ceil(.pi / acos(1 - 0.1 / radius)))
        let step = Double.pi / Double(steps)
        var upper = [Point](), lower = [Point]()
        var last: Int?
        func vertex(_ index: Int) -> Point {
            let angle = Double(index) * step
            return Point(cos(angle), sin(angle)) * radius
        }
        for (a, b) in zip(path, path.dropFirst()) {
            let d = b - a
            let normal = Point(d.y, -d.x) / hypot(d.x, d.y) * radius
            let index = Int((atan2(normal.y, normal.x) / step).rounded())
            if let last {
                // The pinned pen excludes the nearest vertices on clockwise turns only.
                if index > last {
                    lower.append(a)
                    for i in (last + 1)..<index { upper.append(a + vertex(i)) }
                } else if index < last {
                    upper.append(a)
                    for i in stride(from: last, through: index, by: -1) { lower.append(a - vertex(i)) }
                }
            } else if radius >= 1 {
                // The painter forces butt caps below a two-pixel line width.
                for i in (index - steps)...index { upper.append(a + vertex(i)) }
            }
            upper += [a + normal, b + normal]
            lower += [a - normal, b - normal]
            last = index
        }
        if radius >= 1, let last, let end = path.last {
            for i in last...(last + steps) { upper.append(end + vertex(i)) }
        }
        return upper + lower.reversed()
    }
}
