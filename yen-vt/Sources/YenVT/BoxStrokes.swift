import Foundation

extension GlyphPage {
    // Pinned linesChar arms clockwise from up, in multiples of the light stroke.
    private static let junctions: [(Int, Int, Int, Int)] = [
        (0, 1, 1, 0), (0, 2, 1, 0), (0, 1, 2, 0), (0, 2, 2, 0), // ┌┍┎┏
        (0, 0, 1, 1), (0, 0, 1, 2), (0, 0, 2, 1), (0, 0, 2, 2), // ┐┑┒┓
        (1, 1, 0, 0), (1, 2, 0, 0), (2, 1, 0, 0), (2, 2, 0, 0), // └┕┖┗
        (1, 0, 0, 1), (1, 0, 0, 2), (2, 0, 0, 1), (2, 0, 0, 2), // ┘┙┚┛
        (1, 1, 1, 0), (1, 2, 1, 0), (2, 1, 1, 0), (1, 1, 2, 0), // ├┝┞┟
        (2, 1, 2, 0), (2, 2, 1, 0), (1, 2, 2, 0), (2, 2, 2, 0), // ┠┡┢┣
        (1, 0, 1, 1), (1, 0, 1, 2), (2, 0, 1, 1), (1, 0, 2, 1), // ┤┥┦┧
        (2, 0, 2, 1), (2, 0, 1, 2), (1, 0, 2, 2), (2, 0, 2, 2), // ┨┩┪┫
        (0, 1, 1, 1), (0, 1, 1, 2), (0, 2, 1, 1), (0, 2, 1, 2), // ┬┭┮┯
        (0, 1, 2, 1), (0, 1, 2, 2), (0, 2, 2, 1), (0, 2, 2, 2), // ┰┱┲┳
        (1, 1, 0, 1), (1, 1, 0, 2), (1, 2, 0, 1), (1, 2, 0, 2), // ┴┵┶┷
        (2, 1, 0, 1), (2, 1, 0, 2), (2, 2, 0, 1), (2, 2, 0, 2), // ┸┹┺┻
        (1, 1, 1, 1), (1, 1, 1, 2), (1, 2, 1, 1), (1, 2, 1, 2), // ┼┽┾┿
        (2, 1, 1, 1), (1, 1, 2, 1), (2, 1, 2, 1), (2, 1, 1, 2), // ╀╁╂╃
        (2, 2, 1, 1), (1, 1, 2, 2), (1, 2, 2, 1), (2, 2, 1, 2), // ╄╅╆╇
        (1, 2, 2, 2), (2, 1, 2, 2), (2, 2, 2, 1), (2, 2, 2, 2), // ╈╉╊╋
    ]

    private static let halfLines: [(Int, Int, Int, Int)] = [
        (0, 0, 0, 1), (1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), // ╴╵╶╷
        (0, 0, 0, 2), (2, 0, 0, 0), (0, 2, 0, 0), (0, 0, 2, 0), // ╸╹╺╻
        (0, 2, 0, 1), (1, 0, 2, 0), (0, 1, 0, 2), (2, 0, 1, 0), // ╼╽╾╿
    ]

    static func boxStrokes(_ text: String, width w: Int, height h: Int, light: Int) -> [CGRect]? {
        guard let first = text.unicodeScalars.first, (0x2500...0x257F).contains(first.value),
              text.unicodeScalars.count == 1 else { return nil }
        func band(_ size: Int, _ weight: Int) -> Range<Int> {
            let thickness = min(size + size / 4, weight * light)
            let start = max(0, size - thickness) / 2
            return start..<(start + thickness)
        }
        func dashed(_ count: Int, vertical: Bool, weight: Int) -> [CGRect] {
            let length = vertical ? h : w
            let solid = length < count * 2
            let stripe = band(vertical ? w : h, solid ? 1 : weight)
            // Double vertical dashes use a heavy gap even for the light stroke.
            let desired = count == 2 ? (vertical ? 2 : weight) * light : max(4, light)
            let gap = solid ? 0 : min(desired, length / (2 * count))
            let pieces = solid ? 1 : count
            let (pitch, extra) = length.quotientAndRemainder(dividingBy: pieces)
            return (0..<pieces).map { i in
                let start = (vertical ? 0 : gap / 2) + i * pitch + min(i, extra)
                let ink = pitch - gap + (i < extra ? 1 : 0)
                return vertical
                    ? CGRect(x: stripe.lowerBound, y: start, width: stripe.count, height: ink)
                    : CGRect(x: start, y: stripe.lowerBound, width: ink, height: stripe.count)
            }
        }
        switch text {
        case "─", "━":
            let y = band(h, text == "─" ? 1 : 2)
            return [CGRect(x: 0, y: y.lowerBound, width: w, height: y.count)]
        case "│", "┃":
            let x = band(w, text == "│" ? 1 : 2)
            return [CGRect(x: x.lowerBound, y: 0, width: x.count, height: h)]
        case "┄", "┅": return dashed(3, vertical: false, weight: text == "┄" ? 1 : 2)
        case "┆", "┇": return dashed(3, vertical: true, weight: text == "┆" ? 1 : 2)
        case "┈", "┉": return dashed(4, vertical: false, weight: text == "┈" ? 1 : 2)
        case "┊", "┋": return dashed(4, vertical: true, weight: text == "┊" ? 1 : 2)
        case "╌", "╍": return dashed(2, vertical: false, weight: text == "╌" ? 1 : 2)
        case "╎", "╏": return dashed(2, vertical: true, weight: text == "╎" ? 1 : 2)
        default: break
        }
        let u, r, d, l: Int
        switch first.value {
        case 0x2550...0x256C: return doubleBox(first.value, width: w, height: h, light: light)
        case 0x250C...0x254B: (u, r, d, l) = junctions[Int(first.value - 0x250C)]
        case 0x2574...0x257F: (u, r, d, l) = halfLines[Int(first.value - 0x2574)]
        default: return nil
        }
        // A half-line with no perpendicular arm still extends through the light center band.
        let x = band(w, max(1, u, d)), y = band(h, max(1, l, r))
        let up = band(w, u), down = band(w, d), left = band(h, l), right = band(h, r)
        var strokes: [CGRect] = []
        if u > 0 { strokes.append(CGRect(x: up.lowerBound, y: 0, width: up.count, height: y.upperBound)) }
        if d > 0 { strokes.append(CGRect(x: down.lowerBound, y: y.lowerBound, width: down.count, height: h - y.lowerBound)) }
        if l > 0 { strokes.append(CGRect(x: 0, y: left.lowerBound, width: x.upperBound, height: left.count)) }
        if r > 0 { strokes.append(CGRect(x: x.lowerBound, y: right.lowerBound, width: w - x.lowerBound, height: right.count)) }
        return strokes
    }

    private static func doubleBox(_ value: UInt32, width: Int, height: Int, light: Int) -> [CGRect]? {
        // After the two straight lines each direction pair occurs in three weights.
        // Bit 0 points left or up, bit 1 right or down.
        let directions = [(3, 0), (0, 3), (2, 2), (1, 2), (2, 1), (1, 1),
                          (2, 3), (1, 3), (3, 2), (3, 1), (3, 3)]
        guard (0x2550...0x256C).contains(value), light > 0 else { return nil }
        let index = Int(value) - 0x2550
        let (x, y) = directions[index < 2 ? index : 2 + (index - 2) / 3]
        let horizontal = index == 0 || index % 3 != 0
        let vertical = index % 3 != 2
        var result: [CGRect] = []
        func axis(_ arms: Int, _ cross: Int, doubled: Bool, other: Bool, transpose: Bool) {
            let length = transpose ? height : width
            let breadth = transpose ? width : height
            // Ghostty clips to the padded sprite canvas before trimming transparent pixels.
            let maxLength = length + length / 4, maxBreadth = breadth + breadth / 4
            let center = max(0, length - light) / 2
            let middle = max(0, breadth - light) / 2
            for offset in (doubled ? [-1, 1] : [0]) {
                let stripe = middle + offset * light
                let side = offset < 0 ? 1 : 2
                // Opposing double rails turn at the near edge, leaving the channel open.
                let turn = doubled && other && cross & side != 0
                let cap = cross == 3 && arms != 3
                let reach = turn || cap ? -light : (other && cross != 0 ? light : 0)
                for arm in [1, 2] where arms & arm != 0 {
                    let start = arm == 1 ? 0 : max(0, center - reach)
                    let end = arm == 1 ? min(maxLength, center + light + reach) : length
                    let lo = max(0, stripe), hi = min(maxBreadth, stripe + light)
                    guard start < end, lo < hi else { continue }
                    result.append(transpose
                        ? CGRect(x: lo, y: start, width: hi - lo, height: end - start)
                        : CGRect(x: start, y: lo, width: end - start, height: hi - lo))
                }
            }
        }
        axis(x, y, doubled: horizontal, other: vertical, transpose: false)
        axis(y, x, doubled: vertical, other: horizontal, transpose: true)
        return result.isEmpty ? nil : result
    }
}
