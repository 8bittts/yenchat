import Testing
@testable import YenVT

/// Premultiplied pixels, as renderer/generic.zig rebuildRow chooses each cell's alpha.
struct BackgroundOpacityTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    /// The background is #C86432. At half opacity it is 128 of 255.
    private let start = "\u{1b}]11;#c86432\u{7}\u{1b}[?25l"
    private let clear: [UInt8] = [100, 50, 25, 128]

    private func screen(_ f: InkFixture, margins: Margins = Margins(), _ change: (inout PaintSettings) -> Void) throws -> Screen {
        let screen = try Screen(f.font, margins: margins)
        screen.core.perform { _ in change(&screen.core.paint) }
        return screen
    }

    private func bytes(_ image: Bitmap, _ x: Int, _ y: Int) -> [UInt8] {
        Array(image.rgba[(4 * (y * image.width + x))...].prefix(4))
    }

    @Test func onlyTheDefaultBackgroundIsTranslucent() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try screen(f, margins: Margins(left: 2, top: 2, right: 2, bottom: 2)) { $0.backgroundOpacity = 0.5 }
        screen.core.write(Array((start + " \u{1b}[48;2;0;200;0m \u{1b}[48;2;200;100;50m \u{1b}[0;7m \u{1b}[0m ").utf8))
        var frame = try screen.pipeline.capture()
        frame.lines[0].selection = 4...4
        let image = try screen.readback(frame)
        let wanted: [[UInt8]] = [clear, [0, 200, 0, 255], [200, 100, 50, 255], [255, 255, 255, 255],
                                 [255, 255, 255, 255], clear]
        for (column, color) in wanted.enumerated() { #expect(bytes(image, 2 + column * f.w, 2) == color, "column \(column)") }
        #expect(bytes(image, 0, 0) == clear)
        #expect(bytes(image, image.width - 1, image.height - 1) == clear)
    }

    @Test func chosenColorsCanBeTranslucentToo() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try screen(f) { $0.backgroundOpacity = 0.5; $0.translucentCells = true }
        let image = try screen.readback(start + "\u{1b}[48;2;0;200;0m \u{1b}[7m ")
        // 127 of 255 over the background.
        #expect(bytes(image, 0, 0) == [50, 125, 13, 191])
        #expect(bytes(image, f.w, 0) == [255, 255, 255, 255])
    }

    // The app's glass view paints the background at its opacity (renderer/generic.zig:1683).
    @Test func glassLeavesTheBackgroundToTheApp() throws {
        let f = try #require(try InkFixture.cases().first)
        let screen = try screen(f, margins: Margins(left: 2, top: 2, right: 2, bottom: 2)) {
            $0.backgroundOpacity = 0.5
            $0.translucentCells = true
            $0.glass = true
        }
        let image = try screen.readback(start + " \u{1b}[48;2;0;200;0m \u{1b}[7m ")
        #expect(bytes(image, 0, 0) == [0, 0, 0, 0] && bytes(image, 2, 2) == [0, 0, 0, 0])
        #expect(bytes(image, 2 + f.w, 2) == [0, 100, 0, 127])
        #expect(bytes(image, 2 + 2 * f.w, 2) == [255, 255, 255, 255])
    }

    @Test func inkCoversATranslucentBackground() throws {
        for f in try InkFixture.cases() {
            let text = "\u{1b}[?25l\u{1b}[4mag\u{1b}[2mb\u{1b}[0m\u{1b}[1;5H\u{2592}"
            let solid = try Screen(f.font).readback(text)
            let screen = try screen(f) { $0.backgroundOpacity = 0.5 }
            for _ in 0..<2 {
                let image = try screen.readback("\u{1b}[H" + text)
                let wrong = (0..<(image.width * image.height)).filter { i in
                    // White on black, so each byte of the solid picture is the coverage.
                    let coverage = Double(solid.rgba[4 * i])
                    let alpha = coverage + 128 * (255 - coverage) / 255
                    return image.rgba[4 * i] != solid.rgba[4 * i] || abs(Double(image.rgba[4 * i + 3]) - alpha) > 1
                }
                #expect(wrong.isEmpty, "\(f.points) points, scale \(f.scale): \(wrong.count)")
            }
        }
    }

    // shaders.metal adds the background times its opacity before it measures the contrast.
    @Test func contrastSeesTheTranslucentBackground() throws {
        let f = try #require(try InkFixture.cases().first)
        let text = "\u{1b}]11;#ffffff\u{7}\u{1b}[?25l\u{1b}[4;38;2;119;119;119m "
        for (opacity, ink) in [(1.0, UInt8(0)), (0.1, 255)] {
            let screen = try screen(f) { $0.backgroundOpacity = opacity; $0.minimumContrast = 4.5 }
            #expect(bytes(try screen.readback(text), 1, f.underline) == [ink, ink, ink, 255], "opacity \(opacity)")
        }
    }
}
