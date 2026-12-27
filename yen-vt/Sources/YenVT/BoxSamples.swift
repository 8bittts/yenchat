import Foundation

extension GlyphPage {
    static func sampledBox(_ text: String, grid: PhysicalFont, limit: Int) throws -> (CGRect, [UInt8])? {
        guard let scalar = text.unicodeScalars.first, (0x256D...0x2573).contains(scalar.value),
              text.unicodeScalars.count == 1 else { return nil }
        let w = grid.width, h = grid.height, thickness = grid.grid.boxThickness
        guard w <= limit, h <= limit else { throw Full() }
        if scalar.value <= 0x2570 {
            guard let mask = BoxCorner.mask(scalar.value, width: w, height: h, light: thickness) else { return nil }
            return try crop(mask, stride: w + 2 * (w / 4), px: w / 4, py: h / 4)
        }
        return try diagonal(scalar.value, width: w, height: h, light: thickness)
    }

    static func diagonal(_ code: UInt32, width w: Int, height h: Int, light thickness: Int) throws -> (CGRect, [UInt8]) {
        typealias P = SIMD2<Double>
        let px = w / 4, py = h / 4
        let stride = w + 2 * px, rows = h + 2 * py
        let size = P(Double(w), Double(h))
        let extra = size / (2 * Double(max(w, h)))
        let padding = P(Double(px), Double(py))
        func stroke(descending: Bool) -> [UInt8] {
            // Keep the padded coordinates through rounding. Mirroring a finished mask changes cap ties.
            let a = P(descending ? -extra.x : size.x + extra.x, -extra.y) + padding
            let b = P(descending ? size.x + extra.x : -extra.x, size.y + extra.y) + padding
            let delta = b - a
            let n = P(-delta.y, delta.x) / hypot(delta.x, delta.y) * (Double(thickness) / 2)
            let polygon = [a + n, b + n, b - n, a - n].map { $0 * 4 }
            return BoxCoverage.mask(polygon, pitch: stride, rows: rows)
        }
        var mask = stroke(descending: code == 0x2572)
        if code == 0x2573 {
            let second = stroke(descending: true)
            for i in mask.indices {
                let a = Int(mask[i]), b = Int(second[i])
                mask[i] = UInt8(a + b - a * b / 255)
            }
        }
        return try crop(mask, stride: stride, px: px, py: py)
    }

    private static func crop(_ mask: [UInt8], stride: Int, px: Int, py: Int) throws -> (CGRect, [UInt8]) {
        var left = stride, top = mask.count / stride, right = -1, bottom = -1
        for i in mask.indices where mask[i] != 0 {
            let (y, x) = i.quotientAndRemainder(dividingBy: stride)
            left = min(left, x)
            right = max(right, x)
            top = min(top, y)
            bottom = max(bottom, y)
        }
        guard right >= left else { throw VTError.host("Empty box mask") }
        let rect = CGRect(x: left - px, y: top - py, width: right - left + 1, height: bottom - top + 1)
        var cropped = [UInt8]()
        cropped.reserveCapacity((right - left + 1) * (bottom - top + 1))
        for y in top...bottom {
            cropped.append(contentsOf: mask[(y * stride + left)...(y * stride + right)])
        }
        return (rect, cropped)
    }
}
