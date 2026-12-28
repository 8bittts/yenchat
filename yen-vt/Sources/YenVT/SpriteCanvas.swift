import Darwin

/// Ink of one cell. The quarter-cell margin keeps the part of a stroke that leaves the cell.
struct SpriteCanvas {
    typealias P = SIMD2<Double>

    let width, height, light: Int
    private(set) var mask: [UInt8]
    private var px: Int { width / 4 }
    private var py: Int { height / 4 }
    private var pitch: Int { width + 2 * px }
    private var rows: Int { height + 2 * py }
    var size: P { P(Double(width), Double(height)) }
    var stroke: Double { Double(light) }

    init(width: Int, height: Int, light: Int) {
        self.width = width
        self.height = height
        self.light = light
        mask = [UInt8](repeating: 0, count: (width + 2 * (width / 4)) * (height + 2 * (height / 4)))
    }

    /// Replaces the pixels between two corners.
    mutating func box(_ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int, _ shade: UInt8 = 255) {
        let left = max(min(x0, x1) + px, 0), right = min(max(x0, x1) + px, pitch)
        guard left < right else { return }
        for y in max(min(y0, y1) + py, 0)..<max(min(max(y0, y1) + py, rows), 0) {
            for x in left..<right { mask[y * pitch + x] = shade }
        }
    }

    /// Fills cells of a grid laid over the cell. Both edges round outward, so halves of an odd cell overlap.
    mutating func fill(_ x: Range<Int>, of columns: Int, _ y: Range<Int>, of lines: Int) {
        func low(_ i: Int, _ n: Int, _ size: Double) -> Int {
            Int(size - ((1 - Double(i) / Double(n)) * size).rounded())
        }
        func high(_ i: Int, _ n: Int, _ size: Double) -> Int { Int((Double(i) / Double(n) * size).rounded()) }
        box(low(x.lowerBound, columns, size.x), low(y.lowerBound, lines, size.y),
            high(x.upperBound, columns, size.x), high(y.upperBound, lines, size.y))
    }

    /// Composites a second mask of the same cell over the ink.
    mutating func add(_ coverage: [UInt8], _ shade: UInt8 = 255) {
        for i in mask.indices where coverage[i] != 0 {
            let ink = Int(coverage[i]) * Int(shade) / 255, old = Int(mask[i])
            mask[i] = UInt8(ink + old - ink * old / 255)
        }
    }

    mutating func clip() {
        for i in mask.indices {
            let (y, x) = i.quotientAndRemainder(dividingBy: pitch)
            if x < px || x >= px + width || y < py || y >= py + height { mask[i] = 0 }
        }
    }

    mutating func invert() {
        for i in mask.indices { mask[i] = 255 - mask[i] }
        clip()
    }

    mutating func mirror() {
        for y in 0..<rows { mask[(y * pitch)..<((y + 1) * pitch)].reverse() }
    }

    func path(_ x: Double, _ y: Double) -> SpritePath { SpritePath(P(x, y), origin: P(Double(px), Double(py))) }

    func polygon(_ corners: [P]) -> SpritePath {
        var shape = path(corners[0].x, corners[0].y)
        for corner in corners.dropFirst() { shape.line(corner.x, corner.y) }
        shape.closed = true
        return shape
    }

    func circle(_ x: Double, _ y: Double, _ radius: Double) -> SpritePath {
        var shape = path(x + radius, y)
        // One cubic for each half turn stays within the tolerance up to this radius, two do above it.
        let count = abs(radius) < 5.4 ? 2 : 4
        let step = 2 * Double.pi / Double(count), h = 4 / 3 * tan(step / 4)
        for i in 0..<count {
            let a = Double(i) * step, b = Double(i + 1) * step
            let p = P(cos(a), sin(a)) * radius, q = P(cos(b), sin(b)) * radius
            shape.curve(x + p.x - h * p.y, y + p.y + h * p.x, x + q.x + h * q.y, y + q.y - h * q.x, x + q.x, y + q.y)
        }
        shape.closed = true
        return shape
    }

    mutating func fill(_ path: SpritePath, _ shade: UInt8 = 255) { cover(path.points, shade) }

    mutating func draw(_ path: SpritePath) { cover(path.outline(width: stroke), 255) }

    mutating func line(_ a: P, _ b: P) {
        var segment = path(a.x, a.y)
        segment.line(b.x, b.y)
        draw(segment)
    }

    private mutating func cover(_ contour: [P], _ shade: UInt8) {
        guard contour.count > 2 else { return }
        add(BoxCoverage.mask(contour.map { $0 * 4 }, pitch: pitch, rows: rows), shade)
    }
}
