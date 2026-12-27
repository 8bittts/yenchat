import Testing
@testable import YenVT

struct PhysicalFaintTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let black = RGB(0, 0, 0)
    private let clear = "\u{1b}[?25l\u{1b}[0m\u{1b}[H\u{1b}[2K"

    private func faint(_ mask: UInt8) -> UInt8 {
        UInt8((Int(mask) * 128 + 127) / 255)
    }

    @Test func faintTextUsesTheSameMaskAndRestoresNormalInk() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let mask = try f.reference(65)
            try screen.draw(clear + "A\u{1b}[2mA\u{1b}[22mA") { x, y in
                guard x < 3 * f.w && y < f.h else { return black }
                let value = mask[y * f.w + x % f.w]
                let intensity = x / f.w == 1 ? faint(value) : value
                return RGB(intensity, intensity, intensity)
            }
            let cells = try #require(screen.previous?.layout.frame.lines[0].cells)
            #expect(cells.prefix(3).map(\.flags) == [0, 4, 0])
        }
    }

    @Test func faintDecorationsBlendWithAnOpaqueCellBackground() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let screen = try Screen(f.font)
            let top = 14 * f.scale
            let ink = "\u{1b}[2;38;2;255;0;0;48;2;0;0;255;53;9;4:2;58:2::0:255:0m \u{1b}[0m"
            try screen.draw(clear + ink) { x, y in
                guard x < f.w && y < f.h else { return black }
                if y < f.scale || (f.strike..<(f.strike + f.scale)).contains(y) { return RGB(128, 0, 127) }
                if (top..<(top + f.scale)).contains(y) || y >= 16 * f.scale { return RGB(0, 128, 127) }
                return RGB(0, 0, 255)
            }
        }
    }

    @Test func faintDoesNotDimNativeColorOrBlockCursorText() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            let text = "A🙂"
            let plain = try s.readback(clear + text)
            let normal = try s.readback("\u{1b}[H\u{1b}[2 q\u{1b}[?25h")
            let marked = try s.readback(clear + "\u{1b}[2m" + text)
            let layout = try #require(s.previous?.layout)
            #expect(layout.batches().contains { $0.color.w == 1 })
            #expect(!marked.rgba.elementsEqual(plain.rgba))
            let cursor = try s.readback("\u{1b}[H\u{1b}[2 q\u{1b}[?25h")
            #expect(cursor.rgba.elementsEqual(normal.rgba))
            let restored = try s.readback("\u{1b}[?25l")
            #expect(restored.rgba.elementsEqual(marked.rgba))
        }
    }

    @Test func adjacentUnderlinesKeepTheirOwnOpacity() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            for kind in [2, 3, 4] {
                let start = clear + "\u{1b}[4:\(kind)m"
                let normal = try screen.readback(start + "   ")
                let marked = try screen.readback(start + " \u{1b}[2m \u{1b}[22m ")
                let cells = try #require(screen.previous?.layout.frame.lines[0].cells)
                #expect(cells[1].flags == UInt16(kind << 8) | 4)
                var ink = 0
                for y in 0..<normal.height {
                    for x in 0..<(3 * f.w) where kind != 3 || (x % f.w != 0 && x % f.w != f.w - 1) {
                        let plain = normal.pixel(x: x, y: y).r
                        let value = x / f.w == 1 ? faint(plain) : plain
                        #expect(marked.pixel(x: x, y: y) == RGB(value, value, value),
                                "\(f.points)pt \(f.scale)x kind \(kind) column \(x / f.w) x \(x) y \(y), wanted \(value)")
                        if x / f.w == 1 && plain > 0 { ink += 1 }
                    }
                }
                #expect(ink > 0)
            }
        }
    }

    @Test func faintCurvesAndSpacersSurviveClippingAndErase() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let screen = try Screen(f.font)
            try screen.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let scene = clear + "#\u{1b}[2;53;4:3;38;2;255;0;0m\u{FE0F}\u{1b}[0m"
            let image = try screen.readback(scene)
            let cells = try #require(screen.previous?.layout.frame.lines[0].cells)
            try #require(cells[0].wide == 1 && cells[1].wide == 2)
            #expect(cells[0].flags == 0 && cells[1].flags == 0x384)
            #expect(image.pixel(x: 2 * f.w - 1, y: 0) == RGB(128, 0, 0))
            let lower = "\u{1b}[2;1H\u{1b}[48;2;0;0;255m   \u{1b}[0m"
            _ = try screen.readback("\u{1b}[2;1H")
            let changed = try screen.readback(lower)
            #expect(screen.previous?.layout.rows == [1])
            let fresh = try Screen(f.font)
            try fresh.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let expected = try fresh.readback(scene + lower)
            #expect(changed.rgba.elementsEqual(expected.rgba))
            try screen.draw(clear + "\u{1b}[2J") { _, _ in black }
        }
    }

    @Test func faintDashesBlendEachPaddedEdgeInColumnOrder() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            // Pinned sprite widths include the dash in the right margin.
            let dashes: [Range<Int>]
            switch f.w {
            case 8: dashes = [0..<3, 6..<9]
            case 10: dashes = [0..<4, 8..<12]
            case 16: dashes = [0..<6, 12..<18]
            case 19: dashes = [0..<7, 14..<21]
            default: throw VTError.host("Missing dash fixture")
            }
            for (text, levels) in [(" \u{1b}[2m \u{1b}[22m ", [255, 128, 255]),
                                   ("\u{1b}[2m   ", [128, 128, 128])] {
                try s.draw(clear + "\u{1b}[4:5m" + text) { x, y in
                    guard (f.underline..<(f.underline + f.scale)).contains(y) else { return black }
                    var color = 0
                    for (column, level) in levels.enumerated() {
                        if dashes.contains(where: { $0.contains(x - column * f.w) }) {
                            color = level + ((255 - level) * color + 127) / 255
                        }
                    }
                    let value = UInt8(color)
                    return RGB(value, value, value)
                }
            }
        }
    }
}
