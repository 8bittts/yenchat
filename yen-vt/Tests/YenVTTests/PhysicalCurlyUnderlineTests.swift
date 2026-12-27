import Foundation
import Testing
@testable import YenVT

struct PhysicalCurlyUnderlineTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let black = RGB(0, 0, 0), green = RGB(0, 255, 0), blue = RGB(0, 0, 255)

    // Pinned underline_curly at 13 pt, including one column on each side.
    private struct Wave {
        let top: Int
        let rows: [[UInt8]]

        init(_ scale: Int) {
            if scale == 1 {
                top = 14
                rows = [
                    [0,0,0,15,111,111,15,0,0,0],
                    [0,0,15,207,175,175,207,15,0,0],
                    [0,31,207,111,0,0,111,207,31,0],
                    [0,239,95,0,0,0,0,95,239,0],
                ]
            } else {
                top = 29
                rows = [
                    [0,0,0,0,0,0,31,175,239,239,175,31,0,0,0,0,0,0],
                    [0,0,0,0,0,95,255,255,255,255,255,255,95,0,0,0,0,0],
                    [0,0,0,0,95,255,255,159,31,31,159,255,255,95,0,0,0,0],
                    [0,0,0,95,255,255,127,0,0,0,0,127,255,255,95,0,0,0],
                    [0,15,127,255,255,95,0,0,0,0,0,0,95,255,255,127,15,0],
                    [175,255,255,255,95,0,0,0,0,0,0,0,0,95,255,255,255,175],
                    [207,255,191,63,0,0,0,0,0,0,0,0,0,0,63,191,255,207],
                ]
            }
        }

        func alpha(_ x: Int, _ y: Int) -> UInt8 {
            guard rows.indices.contains(y - top), rows[0].indices.contains(x + 1) else { return 0 }
            return rows[y - top][x + 1]
        }
    }

    private func over(_ color: RGB, _ background: RGB, _ alpha: UInt8) -> RGB {
        func channel(_ a: UInt8, _ b: UInt8) -> UInt8 {
            let s = Int(a) * Int(alpha), d = Int(b) * (255 - Int(alpha))
            return UInt8((s + d + 2 + s / 256 + d / 256) / 256)
        }
        return RGB(channel(color.r, background.r), channel(color.g, background.g), channel(color.b, background.b))
    }

    @Test func physicalCurlyColorsCapsAndVisibilityMatchThePaddedSprite() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), screen = try Screen(f.font)
            let red = RGB(231, 41, 93)
            let input = "\u{1b}[?25l\u{1b}[4:3;58:2::231:41:93m \u{1b}[59;38;2;0;255;0m "
                + "\u{1b}[8;48;2;0;0;255mX\u{1b}[1;6H\u{1b}[28;49;9m \u{1b}[3;9H\u{1b}[29m "
            try screen.draw(input) { x, y in
                var pixel = x / f.w == 2 && y < f.h ? blue : black
                pixel = over(red, pixel, wave.alpha(x, y))
                pixel = over(green, pixel, wave.alpha(x - f.w, y))
                pixel = over(green, pixel, wave.alpha(x - 5 * f.w, y))
                if x / f.w == 5 && f.font.strike.contains(y) { return green }
                return over(green, pixel, wave.alpha(x - 8 * f.w, y - 2 * f.h))
            }
            let layout = try #require(screen.previous?.layout)
            #expect(StyleBit.underline(layout.frame.lines[0].cells[0].flags) == 3)
            #expect(layout.batches().count == 7)
            #expect(layout.page.tileCount == 0)
        }
    }
}
