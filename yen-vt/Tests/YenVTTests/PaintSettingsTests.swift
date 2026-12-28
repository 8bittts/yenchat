import Testing
@testable import YenVT

/// Expected pictures come from a second terminal that prints the wanted colors itself.
struct PaintSettingsTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let hidden = "\u{1b}[?25l"

    private func check(_ paint: PaintSettings, _ output: String, looksLike wanted: String,
                       sourceLocation: SourceLocation = #_sourceLocation) throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            screen.core.perform { _ in screen.core.paint = paint }
            let picture = try screen.readback(output)
            let reference = try Screen(f.font).readback(wanted)
            #expect(picture.rgba.elementsEqual(reference.rgba), "\(f.points) points, scale \(f.scale)",
                    sourceLocation: sourceLocation)
        }
    }

    // terminal/style.zig fg: only default text takes the color, and palette colors 0 to 7 become 8 to 15.
    @Test func boldColorReplacesDefaultTextAndBrightensThePalette() throws {
        let color = PaintSettings(bold: .color(.init(red: 1, green: 2, blue: 250)))
        try check(color, hidden + "a\u{1b}[1mb\u{1b}[31mc\u{1b}[38;5;9md\u{1b}[38;2;255;255;255me\u{1b}[38;2;9;99;9mf",
                  looksLike: hidden + "a\u{1b}[1;38;2;1;2;250mb\u{1b}[91mc\u{1b}[91md\u{1b}[38;2;1;2;250me\u{1b}[38;2;9;99;9mf")
        try check(PaintSettings(bold: .bright), hidden + "\u{1b}[1mb\u{1b}[31mc\u{1b}[37;4md\u{1b}[22me",
                  looksLike: hidden + "\u{1b}[1mb\u{1b}[91mc\u{1b}[97;4md\u{1b}[22;37me")
    }

    @Test func boldColorIsTheInkOfAnInverseCell() throws {
        try check(PaintSettings(bold: .bright), hidden + "\u{1b}[1;7;31mb", looksLike: hidden + "\u{1b}[1;38;2;0;0;0;101mb")
    }

    @Test func changedBoldColorRedrawsRowsWithoutNewOutput() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        _ = try screen.readback(hidden + "\u{1b}[1;31mb")
        screen.core.perform { _ in screen.core.paint.bold = .bright }
        let reference = try Screen(f.font).readback(hidden + "\u{1b}[1;91mb")
        #expect(try screen.readback("").rgba.elementsEqual(reference.rgba))
    }

    // renderer/generic.zig: ceil(255 * opacity), for the text and its lines.
    @Test(arguments: [(0.0, 0), (0.25, 64), (1.0, 255)])
    func faintTextHasTheConfiguredOpacity(opacity: Double, alpha: Int) throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        screen.core.perform { _ in screen.core.paint.faintOpacity = opacity }
        let picture = try screen.readback(hidden + "\u{1b}[2;4;53m ")
        for y in [f.underline, 0] {
            #expect(picture.pixel(x: 1, y: y) == RGB(UInt8(alpha), UInt8(alpha), UInt8(alpha)), "row \(y)")
        }
    }

    // WCAG 2.0: #767676 on white is 4.54 to 1 and #777777 is 4.48 to 1.
    @Test func textBelowTheMinimumContrastBecomesBlackOrWhite() throws {
        let paint = PaintSettings(minimumContrast: 4.5)
        try check(paint, hidden + "\u{1b}[48;2;255;255;255;4;9;53;38;2;118;118;118ma\u{1b}[38;2;119;119;119mb",
                  looksLike: hidden + "\u{1b}[48;2;255;255;255;4;9;53;38;2;118;118;118ma\u{1b}[38;2;0;0;0mb")
        try check(paint, hidden + "\u{1b}[38;2;40;40;40ma\u{1b}[7;38;2;200;200;200;48;2;190;190;190mb",
                  looksLike: hidden + "a\u{1b}[48;2;200;200;200;38;2;0;0;0mb")
    }

    // renderer/cell.zig noMinContrast: drawn shapes keep their color, and the lines of the cell do not.
    @Test func drawnShapesKeepALowContrast() throws {
        try check(PaintSettings(minimumContrast: 21), hidden + "\u{1b}[4;38;2;40;40;40m\u{2500}\u{2502}",
                  looksLike: hidden + "\u{1b}[4;58;2;255;255;255;38;2;40;40;40m\u{2500}\u{2502}")
    }

    // shaders.metal contrasted_color measures the color times its opacity and answers an opaque one.
    @Test func faintTextBelowTheMinimumContrastIsOpaque() throws {
        try check(PaintSettings(minimumContrast: 12), hidden + "\u{1b}[2;4ma", looksLike: hidden + "\u{1b}[4ma")
        try check(PaintSettings(minimumContrast: 10), hidden + "\u{1b}[2;4ma", looksLike: hidden + "\u{1b}[2;4ma")
    }

    @Test func cursorTakesItsOpacityWhileFocused() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        screen.core.perform { _ in screen.core.paint.cursorOpacity = 0.25 }
        var frame = try screen.pipeline.capture()
        #expect(try screen.readback(frame).pixel(x: 1, y: 1) == RGB(0, 64, 0))
        frame.focused = false
        let image = try screen.readback(frame)
        #expect(image.pixel(x: 0, y: 0) == RGB(0, 255, 0))
        #expect(image.pixel(x: 1, y: 1) == RGB(0, 0, 0))
    }

    @Test func matchesTakeConfiguredColorsAndCellRoles() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try Screen(f.font)
        screen.core.perform { _ in
            screen.core.paint.search.match = SelectionColors(foreground: .cellBackground, background: .cellForeground)
        }
        screen.core.write(Array((hidden + "\u{1b}[31;44mab").utf8))
        var frame = try screen.pipeline.capture()
        frame.lines[0].highlights = [SearchHighlight(columns: 0...0, selected: false)]
        let reference = try Screen(f.font).readback(hidden + "\u{1b}[34;41ma\u{1b}[31;44mb")
        #expect(try screen.readback(frame).rgba.elementsEqual(reference.rgba))
    }

    // renderer/generic.zig @max(0, @min(1, x)): Zig's @min and @max answer the other value for a value that is no number.
    @Test(arguments: [(Double.nan, 255), (-.nan, 255), (.infinity, 255), (-.infinity, 0), (2, 255), (-1, 0)] as [(Double, UInt8)])
    func anOpacityOutsideItsRangePaintsAsTheEngine(opacity: Double, alpha: UInt8) throws {
        let paint = PaintSettings(cursorOpacity: opacity, backgroundOpacity: opacity, translucentCells: true)
        #expect(paint.backgroundAlpha == alpha && paint.cursorAlpha == alpha)
        let screen = try Screen(try #require(try InkFixture.cases().first).font)
        screen.core.write(Array("\u{1b}[41ma".utf8))
        #expect(paint.alpha(of: try screen.pipeline.capture().lines[0].cells[0], mark: nil) == alpha)
    }
}
