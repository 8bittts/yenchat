import Testing
@testable import YenVT

/// renderer/shaders/shaders.metal cell_bg_fragment and renderer/row.zig neverExtendBg.
struct PanePaddingTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let margins = Margins(left: 5, top: 7, right: 3, bottom: 11)
    private let black = RGB(0, 0, 0), red = RGB(255, 0, 0), green = RGB(0, 255, 0), blue = RGB(0, 0, 255)
    private let paper = RGB(255, 0, 255)

    private func fill(_ color: RGB, _ count: Int = 9) -> String {
        "\u{1b}[48;2;\(color.r);\(color.g);\(color.b)m" + String(repeating: " ", count: count)
    }
    private func row(_ y: Int, _ text: String) -> String { "\u{1b}[0m\u{1b}[\(y + 1);1H" + text }
    private var full: String {
        "\u{1b}[?25l" + row(0, fill(red)) + row(1, fill(green, 4) + fill(blue, 5)) + row(2, fill(paper))
    }

    private func check(_ mode: PaintSettings.Padding, _ output: String, sourceLocation: SourceLocation = #_sourceLocation,
                       margin: (_ column: Int, _ row: Int) -> RGB) throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font, margins: margins)
            screen.core.perform { _ in screen.core.paint.padding = mode }
            let image = try screen.readback(output)
            let plain = try Screen(f.font).readback(output)
            var wrong = [String]()
            for i in 0..<(image.width * image.height) {
                let x = i % image.width - margins.left, y = i / image.width - margins.top
                let inside = (0..<plain.width).contains(x) && (0..<plain.height).contains(y)
                let wanted = inside ? plain.pixel(x: x, y: y)
                    : margin(x < 0 ? -1 : min(9, x / f.w), y < 0 ? -1 : min(3, y / f.h))
                if image.pixel(x: x + margins.left, y: y + margins.top) != wanted { wrong.append("\(x),\(y)") }
            }
            #expect(wrong.isEmpty, "\(f.points) points, scale \(f.scale): \(wrong.count), first \(wrong.prefix(4))",
                    sourceLocation: sourceLocation)
        }
    }

    private func nearest(_ column: Int, _ row: Int) -> RGB {
        [red, column < 4 ? green : blue, paper][min(2, max(0, row))]
    }

    @Test func paddingHasTheBackgroundColor() throws {
        try check(.background, full) { _, _ in black }
    }

    @Test func extendedPaddingHasTheColorOfTheNearestCell() throws {
        try check(.extend, full, margin: nearest)
        try check(.extendAlways, full, margin: nearest)
    }

    // Column 9 and row 3 are past the grid.
    @Test func rowWithADefaultCellDoesNotExtendUpOrDown() throws {
        let top = full + row(0, "\u{1b}[49mx")
        try check(.extend, top) { x, y in y < 0 || (y == 0 && x < 0) ? black : nearest(x, y) }
        try check(.extendAlways, top) { x, y in y <= 0 && x <= 0 ? black : nearest(x, y) }
        try check(.extend, full + row(2, fill(black, 1))) { x, y in y > 2 || (y == 2 && x < 0) ? black : nearest(x, y) }
    }

    @Test func rowWithAPowerlineShapeOrAPromptDoesNotExtendUpOrDown() throws {
        for scalar in ["\u{E0B0}", "\u{E0CA}", "\u{E0D4}"] {
            try check(.extend, full + "\u{1b}[H" + fill(red, 0) + "\u{1b}[8m" + scalar) { x, y in y < 0 ? black : nearest(x, y) }
        }
        try check(.extend, full + "\u{1b}[H" + fill(red, 0) + "\u{1b}[8m\u{E0CB}\u{E0D3}", margin: nearest)
        try check(.extend, "\u{1b}[?25l\u{1b}]133;A\u{7}" + fill(red) + row(1, fill(green, 4) + fill(blue, 5))
                  + row(2, fill(paper))) { x, y in y < 0 ? black : nearest(x, y) }
    }

    @Test func partialRedrawPaintsThePaddingOfItsRows() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font, margins: margins), fresh = try Screen(f.font, margins: margins)
            for s in [screen, fresh] { s.core.perform { _ in s.core.paint.padding = .extend } }
            _ = try screen.readback(full)
            var output = full
            for change in [row(0, fill(blue)), row(2, "x"), row(2, fill(red)), row(1, fill(red) + "g")] {
                output += change
                let image = try screen.readback(change)
                try #require((screen.previous?.layout.rows.count ?? 3) < 3)
                fresh.previous = nil
                #expect(try fresh.readback("\u{1b}c" + output).rgba.elementsEqual(image.rgba))
            }
        }
    }
}
