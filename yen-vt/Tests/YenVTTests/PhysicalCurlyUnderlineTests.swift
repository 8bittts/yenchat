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

    @Test func physicalCurlyWideTailCursorKeepsBothCyclesAndOverhang() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), screen = try Screen(f.font)
            let input = "\u{1b}[?25l\u{1b}[1;2H\u{1b}[4:3;58:2::255:0:0;48;2;0;0;255m\u{3000}"
                + "\u{1b}[0m\u{1b}[1;3H"
            for (index, sequence) in [input, "\u{1b}[?25h\u{1b}[2 q", "\u{1b}[4 q"].enumerated() {
                try screen.draw(sequence) { x, y in
                    let inside = (f.w..<(3 * f.w)).contains(x)
                    if index == 2 && inside && y == f.underline { return green }
                    var result = inside && y < f.h ? (index == 1 ? green : blue) : black
                    for col in [1, 2] {
                        let color = index == 1 ? black : RGB(255, 0, 0)
                        result = over(color, result, wave.alpha(x - col * f.w, y))
                    }
                    return result
                }
                let frame = try #require(screen.previous?.layout.frame)
                #expect(frame.cursor?.x == 2 && frame.lines[0].cells[2].wide == 2)
            }
        }
    }

    @Test func physicalCurlyReplaysClippedRowsAndErasesPreviousInk() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), screen = try Screen(f.font)
            func draw(_ input: String, active: Bool, filled: Bool, rows: [Int]) throws {
                try screen.draw(input) { x, y in
                    let bg = filled && x < f.w && y >= 2 * f.h ? blue : black
                    return active ? over(green, bg, wave.alpha(x, y - f.h)) : bg
                }
                #expect(screen.previous?.layout.rows == rows)
            }
            try draw("\u{1b}[?25l\u{1b}[2;1H", active: false, filled: false, rows: [0, 1, 2])
            try draw("\u{1b}[4:3;38;2;0;255;0m \u{1b}[0m\r", active: true, filled: false, rows: [1, 2])
            try draw("\u{1b}[3;1H", active: true, filled: false, rows: [1, 2])
            try draw("\u{1b}[48;2;0;0;255m \u{1b}[0m\r", active: true, filled: true, rows: [2])
            try draw("\u{1b}[2;1H", active: true, filled: true, rows: [1, 2])
            try draw(" \r", active: false, filled: true, rows: [1, 2])
        }
    }

    @Test func physicalCurlyClampsThePeakOnSmallPaddedGrids() throws {
        let data = try #require(try InkFixture.cases().first).data
        for (points, scale) in [(4.0, 1), (5.0, 1), (1.75, 2), (2.5, 2)] {
            let font = try PhysicalFont(data: data, points: points, scale: scale)
            let rows: [[UInt8]] = font.width == 2 ? [[239,239],[63,63]] : [[15,95,15],[207,159,207],[63,0,63]]
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:3m \u{1b}[3;1H ") { x, y in
                let i = (y >= 2 * font.height ? y - 2 * font.height : y) - font.height + rows.count - 1
                guard x < font.width && rows.indices.contains(i) else { return black }
                let a = rows[i][x]
                return RGB(a, a, a)
            }
        }
    }

    @Test func physicalCurlyRespectsCombiningInkAndWideGlyphOrder() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), screen = try Screen(f.font)
            let red = RGB(255, 0, 0), white = RGB(255, 255, 255)
            let initial = "\u{1b}[?25lA\u{35c}"
            let plain = try screen.readback(initial)
            let overlap = (0..<(f.w * f.h)).filter { i in
                let x = i % f.w, y = i / f.w
                return plain.pixel(x: f.w + x, y: y).g > 0 && wave.alpha(x, y) != 0
            }
            try #require(!overlap.isEmpty)
            try screen.draw("\u{1b}[1;2H\u{1b}[4:3;58:2::255:0:0m ") { x, y in
                over(red, plain.pixel(x: x, y: y), wave.alpha(x - f.w, y))
            }
            for text in ["g", "한"] {
                let sample = try Screen(f.font)
                let ink = try sample.readback("\u{1b}[?25l" + text)
                let wide = text == "한"
                try sample.draw("\r\u{1b}[4:3;58:2::255:0:0m" + text) { x, y in
                    let first = over(red, black, wave.alpha(x, y))
                    let glyph = over(white, first, ink.pixel(x: x, y: y).g)
                    return wide ? over(red, glyph, wave.alpha(x - f.w, y)) : glyph
                }
                let line = try #require(sample.previous?.layout.frame.lines.first)
                #expect(line.cells[0].wide == (wide ? 1 : 0))
                if wide { #expect(StyleBit.underline(line.cells[1].flags) == 3) }
            }
        }
    }

    @Test func physicalCurlyThinCapsBlendInColumnOrder() throws {
        let data = try #require(try InkFixture.cases().first).data
        for (points, scale) in [(6.0, 1), (4.0, 2)] {
            let font = try PhysicalFont(data: data, points: points, scale: scale)
            let rows: [[UInt8]] = scale == 1
                ? [[0,0,95,95,0,0],[15,159,207,207,159,15],[0,143,15,15,143,0]]
                : [[0,0,31,127,31,0,0],[0,47,239,159,239,47,0],[15,239,63,0,63,239,15]]
            let screen = try Screen(font)
            let input = "\u{1b}[?25l\u{1b}[1;2H\u{1b}[4:3;58:2::255:0:0m \u{1b}[58:2::0:255:0m "
            try screen.draw(input) { x, y in
                let row = y - font.height + 2
                guard rows.indices.contains(row) else { return black }
                func alpha(_ col: Int) -> UInt8 {
                    let i = x - col * font.width + 1
                    return rows[row].indices.contains(i) ? rows[row][i] : 0
                }
                return over(green, RGB(alpha(1), 0, 0), alpha(2))
            }
        }
    }

    @Test func physicalCurlyAndSegmentedCoverageStayIndependent() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), screen = try Screen(f.font)
            try screen.draw("\u{1b}[?25l\u{1b}[8;9;4:3mX") { _, _ in black }
            try #require(screen.previous?.layout.curl == nil)
            let base = try screen.readback("\r\u{1b}[0;4:4;58:2::255:0:0m \u{1b}[1;5H\u{1b}[4:5;58:2::0:0:255m ")
            let separated = try #require(screen.previous?.layout.patterns)
            var first: CurlyUnderline?
            for ink in [green, RGB(159, 41, 78)] {
                let style = "\u{1b}[4:3;58:2::\(ink.r):\(ink.g):\(ink.b)m"
                try screen.draw("\u{1b}[1;2H" + style + " \u{1b}[1;6H ") { x, y in
                    let left = over(ink, base.pixel(x: x, y: y), wave.alpha(x - f.w, y))
                    return over(ink, left, wave.alpha(x - 5 * f.w, y))
                }
                let layout = try #require(screen.previous?.layout)
                let curl = try #require(layout.curl)
                if let first { #expect(first === curl) } else { first = curl }
                #expect(layout.patterns === separated)
                #expect(layout.batches().count == 5 && layout.page.tileCount == 0)
            }
        }
    }

    @Test func physicalCurlyTransparentMarginsDoNotDamageAdjacentRows() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            for size: CGFloat in [3, 7.9, 8.5, 9] {
                let font = try PhysicalFont(data: data, points: size / CGFloat(scale), scale: scale)
                let screen = try Screen(font)
                let rows: [[UInt8]] = size == 3 ? [[79,79],[223,223]]
                    : [[0,0,31,127,31,0,0],[0,47,239,159,239,47,0],[15,239,63,0,63,239,15]]
                try screen.draw("\u{1b}[?25l\u{1b}[2;2H") { _, _ in black }
                try screen.draw("\u{1b}[4:3m \u{1b}[0m\u{1b}[D") { x, y in
                    let i = y - 2 * font.height + rows.count
                    let j = x - font.width + (size == 3 ? 0 : 1)
                    guard rows.indices.contains(i), rows[i].indices.contains(j) else { return black }
                    let a = rows[i][j]
                    return RGB(a, a, a)
                }
                #expect(screen.previous?.layout.rows == [1])
                try screen.draw(" \u{1b}[D") { _, _ in black }
                #expect(screen.previous?.layout.rows == [1])
            }
        }
    }

    @Test func physicalCurlyPaintsEachWideStrikeAfterItsOwnWave() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 2.5 / CGFloat(scale), scale: scale)
            try #require(font.width == 2 && font.height == 3 && font.strike == 1..<2)
            let screen = try Screen(font)
            let text = "\u{1b}[?25l\u{1b}[4:3;9;38;2;0;255;0;58:2::255:0:0m\u{3000}"
            try screen.draw(text) { x, y in
                guard x < 4 else { return black }
                if y == 1 { return green }
                return y == 2 ? RGB(63, 0, 0) : black
            }
            let cells = try #require(screen.previous?.layout.frame.lines.first?.cells)
            #expect(cells[0].wide == 1 && cells[1].wide == 2)
            #expect(cells[1].flags & StyleBit.strikethrough != 0)
        }
    }

    @Test func physicalCurlyFaintCapsCompositeInColumnOrder() throws {
        let white = RGB(255, 255, 255)
        for f in try InkFixture.cases() where f.points == 13 {
            let wave = Wave(f.scale), s = try Screen(f.font)
            try s.draw("\u{1b}[?25l\u{1b}[4:3m \u{1b}[2m \u{1b}[22m ") { x, y in
                let left = wave.alpha(x, y)
                let mask = wave.alpha(x - f.w, y)
                let alpha = Double(mask) / 255 * (128.0 / 255)
                let value = UInt8((255 * alpha + Double(left) * (1 - alpha)).rounded())
                return over(white, RGB(value, value, value), wave.alpha(x - 2 * f.w, y))
            }
        }
    }
}
