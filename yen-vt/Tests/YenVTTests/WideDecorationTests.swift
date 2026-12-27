import Testing
@testable import YenVT

struct WideDecorationTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let red = RGB(255, 0, 0), white = RGB(255, 255, 255)

    private func grids() throws -> [InkFixture] {
        let grids = try InkFixture.cases().filter { $0.points == 13 }
        try #require(grids.map(\.scale).sorted() == [1, 2])
        return grids
    }

    private func background(_ c: RGB) -> String {
        "\u{1b}[0;48;2;\(c.r);\(c.g);\(c.b)m"
    }

    @Test func physicalWideColorGlyphSeparatesLeadAndTailUnderlinesBelowBothStrikes() throws {
        for f in try grids() {
            let screen = try Screen(f.font)
            // Symmetric samples inside each stroke, clear of neighboring sprite caps.
            let samples = [(1, f.scale, f.underline), (2, f.scale, f.underline - f.scale),
                           (3, 3 * f.scale, f.underline), (4, f.scale, f.underline - 1), (5, f.scale, f.underline)]
            for (kind, offset, y) in samples {
                let style = "\u{1b}[4:\(kind);58:2::255:0:0m"
                let plain = try screen.readback("\u{1b}[?25l\r\u{1b}[0m🟩 " + style + "  ")
                let xs = [f.w - 1 - offset, f.w + offset]
                let stroke = plain.pixel(x: 3 * f.w + xs[0], y: y)
                try #require(stroke.r > 0 && stroke == plain.pixel(x: 3 * f.w + xs[1], y: y))
                if kind == 4 { try #require(stroke.r < 255) }

                // Solid backgrounds isolate each paint order without assuming the emoji's color or opacity.
                let below = try screen.readback("\r" + background(stroke) + "🟩")
                let swatches = xs.map { background(plain.pixel(x: $0, y: y)) + style + " " }.joined()
                let above = try screen.readback("\r" + swatches)
                let actual = try screen.readback("\r\u{1b}[0m" + style + "\u{1b}[9m🟩")
                for x in xs {
                    let detail = "SGR 4:\(kind) at \(f.scale)x, x=\(x)"
                    let under = below.pixel(x: x, y: y), over = above.pixel(x: x, y: y)
                    try #require(under != over, "\(detail)")
                    #expect(actual.pixel(x: x, y: y) == (x < f.w ? under : over), "\(detail)")
                    let ink = plain.pixel(x: x, y: f.strike)
                    try #require(ink.g > ink.r)
                    #expect(actual.pixel(x: x, y: f.strike) == white, "\(detail)")
                }
            }
        }
    }

    @Test func physicalWideMonochromeStrokesBesideAnOverlappingDescender() throws {
        for f in try grids() {
            let screen = try Screen(f.font)
            let plain = try screen.readback("\u{1b}[?25l한g")
            let filled = try screen.readback("\r" + background(red) + "한g")
            let rows = f.scale == 1 ? [14, 16] : [28, 29, 32, 33]
            let ink = (0..<(2 * f.w * f.h)).map { plain.pixel(x: $0 % (2 * f.w), y: $0 / (2 * f.w)) }
            try #require(ink.contains { $0.g > 0 } && ink.allSatisfy { $0.r == $0.g && $0.g == $0.b })
            try #require((2 * f.w..<3 * f.w).contains { filled.pixel(x: $0, y: rows[0]).g > 0 })
            try screen.draw("\r\u{1b}[0;4:2;58:2::255:0:0;9m한g") { x, y in
                if x < 3 * f.w {
                    if (f.strike..<(f.strike + f.scale)).contains(y) { return white }
                    if rows.contains(y) { return x / f.w == 1 ? red : filled.pixel(x: x, y: y) }
                }
                return plain.pixel(x: x, y: y)
            }
        }
    }
}
