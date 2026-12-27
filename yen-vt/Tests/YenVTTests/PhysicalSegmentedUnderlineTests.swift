import Foundation
import Testing
@testable import YenVT

struct PhysicalSegmentedUnderlineTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let black = RGB(0, 0, 0), green = RGB(0, 255, 0), blue = RGB(0, 0, 255)

    // Nonzero scanlines from the pinned Ghostty sprites, including right padding.
    private struct Mask {
        let edge, center: [UInt8]
        let dashes: [Range<Int>]

        init(_ width: Int) throws {
            switch width {
            case 8:
                edge = [0,31,0,15,15,0,31,0]
                center = [63,255,0,159,159,0,255,63]
                dashes = [0..<3, 6..<9]
            case 16:
                edge = [0,15,95,31,0,0,0,63,63,0,0,0,31,95,15,0]
                center = [0,159,255,239,0,0,63,255,255,63,0,0,239,255,159,0]
                dashes = [0..<6, 12..<18]
            case 10:
                edge = [0,31,0,31,0,0,31,0,31,0]
                center = [95,223,0,223,95,95,223,0,223,95]
                dashes = [0..<4, 8..<12]
            case 19:
                edge = [0,31,79,15,0,0,47,79,0,0,0,79,47,0,0,15,79,31,0]
                center = [0,239,255,175,0,47,255,255,111,0,111,255,255,47,0,175,255,239,0]
                dashes = [0..<7, 14..<21]
            default: throw VTError.host("Missing segmented underline fixture")
            }
        }

        func alpha(_ kind: Int, _ x: Int, _ y: Int, _ f: InkFixture) -> UInt8 {
            let stem = (f.underline..<(f.underline + f.scale)).contains(y)
            if kind == 5 { return stem && dashes.contains { $0.contains(x) } ? 255 : 0 }
            guard center.indices.contains(x) else { return 0 }
            if stem { return center[x] }
            return y == f.underline - 1 || y == f.underline + f.scale ? edge[x] : 0
        }
    }

    private func wide(_ kind: Int, scale: Int) throws {
        let fixtures = try InkFixture.cases().filter { $0.scale == scale }
        try #require(fixtures.count == 2)
        for f in fixtures {
            let screen = try Screen(f.font)
            let mask = try Mask(f.w)
            let input = "\u{1b}[?25l\u{1b}[1;2H\u{1b}[4:\(kind);58:2::255:0:0;48;2;0;0;255m\u{3000}"
                + "\u{1b}[1;6H\u{1b}[8mX\u{1b}[1;8H\u{1b}[28;49;59;38;2;0;255;0m \u{1b}[0m\u{1b}[1;3H"
            for (index, sequence) in [input, "\u{1b}[?25h\u{1b}[2 q", "\u{1b}[4 q"].enumerated() {
                try screen.draw(sequence) { x, y in
                    guard y < f.h else { return black }
                    if x / f.w == 5 { return blue }
                    if x >= 7 * f.w { return RGB(0, mask.alpha(kind, x - 7 * f.w, y, f), 0) }
                    let a = max(mask.alpha(kind, x - f.w, y, f), mask.alpha(kind, x - 2 * f.w, y, f))
                    let inside = (f.w..<(3 * f.w)).contains(x)
                    if index == 1 { return inside ? RGB(0, 255 - a, 0) : black }
                    if index == 2 && inside && y == f.underline { return green }
                    return RGB(a, 0, inside ? 255 - a : 0)
                }
                let frame = try #require(screen.previous?.layout.frame)
                #expect(frame.cursor?.x == 2 && frame.lines[0].cells[2].wide == 2)
            }
        }
    }

    @Test func physicalDottedWideCursorAtOneScale() throws { try wide(4, scale: 1) }
    @Test func physicalDottedWideCursorAtDoubleScale() throws { try wide(4, scale: 2) }
    @Test func physicalDashedWideCursorAtOneScale() throws { try wide(5, scale: 1) }
    @Test func physicalDashedWideCursorAtDoubleScale() throws { try wide(5, scale: 2) }

    @Test func physicalSegmentedUnderlineComposesWithNeighboringInk() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let mask = try Mask(f.w)
            let text = "\u{1b}[?25l\u{1b}[4:5;58:2::255:0:0m \u{1b}[4:4;58:2::0:255:0m \u{1b}[59;7m "
            try screen.draw(text) { x, y in
                guard y < f.h else { return black }
                if x / f.w == 2 {
                    let gray = 255 - mask.alpha(4, x - 2 * f.w, y, f)
                    return RGB(gray, gray, gray)
                }
                let dot = mask.alpha(4, x - f.w, y, f)
                return RGB(mask.alpha(5, x, y, f) == 0 ? 0 : 255 - dot, dot, 0)
            }
        }
    }

    @Test func physicalDottedUnderlineBlendsOverPreviousCombiningInk() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let mask = try Mask(f.w)
            let initial = "\u{1b}[?25lA\u{35c}"
            let plain = try screen.readback(initial)
            let overlap = (0..<(f.w * f.h)).filter { i in
                let x = i % f.w, y = i / f.w
                let a = mask.alpha(4, x, y, f)
                return a > 0 && a < 255 && plain.pixel(x: x + f.w, y: y).g > 0
            }
            try #require(!overlap.isEmpty)
            func check(_ target: Screen, prefix: String, color: String) throws {
                try target.draw(prefix + "\u{1b}[1;2H\u{1b}[4:4;58:2::\(color)m ") { x, y in
                    let a = mask.alpha(4, x - f.w, y, f)
                    let before = plain.pixel(x: x, y: y)
                    guard a != 0 else { return before }
                    let dst = Int(before.g) * (255 - Int(a))
                    let remaining = UInt8((dst + 2 + (dst >> 8)) >> 8)
                    let src = 255 * Int(a)
                    let tinted = UInt8((src + dst + 2 + (src >> 8) + (dst >> 8)) >> 8)
                    return color == "255:0:0" ? RGB(tinted, remaining, remaining) : RGB(remaining, remaining, tinted)
                }
            }
            try check(Screen(f.font), prefix: initial, color: "255:0:0")
            try check(screen, prefix: "", color: "255:0:0")
            try check(screen, prefix: "", color: "0:0:255")
        }
    }

    @Test func physicalDashedUnderlineStartsInPaddingAndClipsAtRightEdge() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 10 / CGFloat(scale), scale: scale)
            try #require(font.width == 6 && font.height == 13)
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:5;58:2::63:140:240m \u{1b}[1;9H ") { x, y in
                let dash = x < 3 || x == 6 || (48..<51).contains(x)
                return y == 12 && dash ? RGB(63, 140, 240) : black
            }
        }
    }

    @Test func physicalDottedUnderlineRoundsEachColorChannel() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 10 / CGFloat(scale), scale: scale)
            try #require(font.width == 6 && font.height == 13)
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:4;58:2::63:140:240;48;2;11;33;70m ") { x, y in
                guard x < 6 else { return black }
                let center = x == 1 || x == 4
                if y == 13 && center { return RGB(7, 17, 29) }
                if y == 12 && center { return RGB(63, 140, 240) }
                if y == 12 || y == 11 && center { return RGB(17, 46, 90) }
                return y < 13 ? RGB(11, 33, 70) : black
            }
        }
    }

    @Test func physicalDottedOverhangFollowsDestinationAndDamage() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 10 / CGFloat(scale), scale: scale)
            try #require(font.width == 6 && font.height == 13)
            let screen = try Screen(font)
            let rows: [[UInt8]] = [[0,31,0,0,31,0], [31,255,31,31,255,31], [0,31,0,0,31,0]]
            func draw(_ input: String, dots: Bool, bottomBlue: Bool) throws {
                try screen.draw(input) { x, y in
                    guard x < 6 else { return black }
                    let a: UInt8 = dots && rows.indices.contains(y - 24) ? rows[y - 24][x] : 0
                    return RGB(a, 0, bottomBlue && y >= 26 ? 255 - a : 0)
                }
            }
            try draw("\u{1b}[?25l\u{1b}[2;1H", dots: false, bottomBlue: false)
            try draw("\u{1b}[4:4;58:2::255:0:0m \u{1b}[0m\r", dots: true, bottomBlue: false)
            #expect(screen.previous?.layout.rows == [1, 2])
            try draw("\u{1b}[3;1H", dots: true, bottomBlue: false)
            try draw("\u{1b}[48;2;0;0;255m \u{1b}[0m\r", dots: true, bottomBlue: true)
            #expect(screen.previous?.layout.rows == [2])
            try draw("\u{1b}[2;1H", dots: true, bottomBlue: true)
            try draw(" \r", dots: false, bottomBlue: true)
            #expect(screen.previous?.layout.rows == [1, 2])
        }
    }

    @Test func physicalSegmentedUnderlineClipsToTinyCanvas() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 2.5 / CGFloat(scale), scale: scale)
            try #require(font.width == 2 && font.height == 3)
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:4m \u{1b}[4:5m ") { x, y in
                if x < 2 && (1...2).contains(y) { return RGB(95, 95, 95) }
                return x == 2 && y == 2 ? RGB(255, 255, 255) : black
            }
        }
    }

    @Test func physicalSegmentedUnderlineKeepsFallbackGlyphCoverage() throws {
        for f in try InkFixture.cases() {
            let mask = try Mask(f.w)
            for text in ["한", "🙂"] {
                let screen = try Screen(f.font)
                var backgrounds = [UInt8: Bitmap]()
                for level in Set(mask.edge + mask.center + [0, 255]) {
                    backgrounds[level] = try screen.readback("\u{1b}[?25l\r\u{1b}[0;48;2;\(level);0;0m" + text)
                }
                for kind in [4, 5] {
                    try screen.draw("\r\u{1b}[0;4:\(kind);58:2::255:0:0m" + text) { x, y in
                        let lead = mask.alpha(kind, x, y, f)
                        let ink = backgrounds[lead]!.pixel(x: x, y: y)
                        let tail = Int(mask.alpha(kind, x - f.w, y, f))
                        guard tail != 0 else { return ink }
                        if tail == 255 { return RGB(255, 0, 0) }
                        func blend(_ source: Int, _ base: UInt8) -> UInt8 {
                            let src = source * tail, dst = Int(base) * (255 - tail)
                            return UInt8((src + dst + 2 + src / 256 + dst / 256) / 256)
                        }
                        return RGB(blend(255, ink.r), blend(0, ink.g), blend(0, ink.b))
                    }
                }
            }
        }
    }
}

extension PhysicalSegmentedUnderlineTests {
    @Test func physicalSegmentedUnderlineRepeatsOneMaskPerBlankRun() throws {
        for f in try InkFixture.cases() {
            let mask = try Mask(f.w)
            for style in [4, 5] {
                for length in [1, 6] {
                    let screen = try Screen(f.font)
                    let text = "\u{1b}[?25l\u{1b}[1;2H\u{1b}[4:\(style);58:2::255:0:0m"
                        + String(repeating: " ", count: length)
                    try screen.draw(text) { x, y in
                        guard x >= f.w else { return black }
                        let cell = min(x / f.w, length)
                        return RGB(mask.alpha(style, x - cell * f.w, y, f), 0, 0)
                    }
                    let layout = try #require(screen.previous?.layout)
                    #expect(layout.batches().count == 2)
                    #expect(layout.page.tileCount == 0)
                    #expect(layout.page.pending.isEmpty)
                }
            }
        }
    }

    @Test func physicalSegmentedUnderlineSplitsRunAtBlockCursor() throws {
        for f in try InkFixture.cases() {
            let mask = try Mask(f.w)
            for style in [4, 5] {
                let screen = try Screen(f.font)
                let text = "\u{1b}[4:\(style);58:2::255:0:0m      \u{1b}[0m\u{1b}[1;3H\u{1b}[2 q"
                try screen.draw(text) { x, y in
                    guard y < f.h else { return black }
                    let cell = min(x / f.w, 5)
                    let a = mask.alpha(style, x - cell * f.w, y, f)
                    return cell == 2 ? RGB(0, 255 - a, 0) : RGB(a, 0, 0)
                }
                #expect(screen.previous?.layout.batches().count == 5)
                try screen.draw("\u{1b}[?25l") { x, y in
                    let cell = min(x / f.w, 5)
                    return RGB(mask.alpha(style, x - cell * f.w, y, f), 0, 0)
                }
                #expect(screen.previous?.layout.batches().count == 2)
            }
        }
    }

    @Test func physicalSegmentedUnderlineKeepsGlyphBetweenMatchingRuns() throws {
        for f in try InkFixture.cases() {
            let mask = try Mask(f.w)
            let screen = try Screen(f.font)
            let first = "\u{1b}[?25l\u{1b}[4:4;58:2::255:0:0mA\u{35c}"
            let before = try screen.readback(first)
            try screen.draw("   ") { x, y in
                let ink = before.pixel(x: x, y: y)
                guard (1...3).contains(x / f.w) else { return ink }
                let a = Int(mask.alpha(4, x % f.w, y, f))
                let dst = Int(ink.g) * (255 - a)
                let src = 255 * a
                let other = UInt8((dst + 2 + (dst >> 8)) >> 8)
                return RGB(UInt8((src + dst + 2 + (src >> 8) + (dst >> 8)) >> 8), other, other)
            }
            // Two strips, the letter and its mark. The mark is its own glyph.
            #expect(screen.previous?.layout.batches().count == 5)
        }
    }

    @Test func physicalSegmentedUnderlineClipsAndErasesAtBottomRight() throws {
        let data = try #require(try InkFixture.cases().first).data
        for scale in [1, 2] {
            let font = try PhysicalFont(data: data, points: 10 / CGFloat(scale), scale: scale)
            try #require(font.width == 6 && font.height == 13)
            let screen = try Screen(font)
            for style in [4, 5] {
                try screen.draw("\u{1b}[?25l\u{1b}[3;9H\u{1b}[4:\(style)m ") { x, y in
                    guard x >= 48 else { return black }
                    if style == 5 { return y == 38 && x < 51 ? RGB(255, 255, 255) : black }
                    let center = x == 49 || x == 52
                    let a: UInt8 = y == 38 ? (center ? 255 : 31) : y == 37 && center ? 31 : 0
                    return RGB(a, a, a)
                }
                try screen.draw("\u{1b}[3;9H\u{1b}[8mX\u{1b}[0m") { _, _ in black }
                #expect(screen.previous?.layout.rows == [2])
            }
        }
    }
}

extension PhysicalSegmentedUnderlineTests {
    @Test func physicalSegmentedUnderlineKeepsCoverageIndependentOfColor() throws {
        for f in try InkFixture.cases() {
            let oracle = try Mask(f.w)
            let patterns = try UnderlinePatterns(f.font)
            try #require(patterns.pitch == f.w && patterns.padding == 0)
            try #require(patterns.coverage.count == patterns.pitch * patterns.dashes.rows.upperBound)
            #expect(!patterns.dots.rows.overlaps(patterns.dashes.rows))
            for (kind, strip) in [(4, patterns.dots), (5, patterns.dashes)] {
                for y in -(f.h / 4)..<(f.h + f.h / 4) {
                    let row = strip.rows.lowerBound + y - strip.top
                    let columns = -(f.w / 4)..<(f.w + f.w / 4)
                    let cpu = columns.map { x -> UInt8 in
                        guard strip.rows.contains(row), (0..<(f.w + strip.spill)).contains(x) else { return 0 }
                        return patterns.coverage[row * patterns.pitch + x % patterns.pitch]
                    }
                    #expect(cpu == columns.map { oracle.alpha(kind, $0, y, f) })
                }
            }
        }
    }
}
