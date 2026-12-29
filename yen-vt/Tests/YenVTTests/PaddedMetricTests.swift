import Foundation
import Metal
import Testing
@testable import YenVT

struct PaddedMetricTests {
    @Test func physicalMetricsAllowUnderlineInGhosttyBottomPadding() throws {
        let data = try Fixture.font()
        for (pt, scale, w, h, strike) in [(4.0, 1, 2, 5, 3), (5.0, 1, 3, 7, 4),
                                          (1.75, 2, 2, 5, 3), (2.5, 2, 3, 7, 4)] {
            let label = "\(pt)pt@\(scale)x"
            do {
                let font = try PhysicalFont(data: data, points: pt, scale: scale)
                #expect(font.width == w && font.height == h && font.baseline == 1)
                #expect(font.underline == h..<(h + 1))
                #expect(font.strike == strike..<(strike + 1))
            } catch {
                Issue.record("\(label) failed before layout: \(error)")
            }
        }
    }

    private typealias Screen = PhysicalDoubleUnderlineTests.Screen

    private func grids() throws -> [PhysicalFont] {
        let data = try Fixture.font()
        return try [(4.0, 1), (5.0, 1), (1.75, 2), (2.5, 2)].map { pt, scale in
            try PhysicalFont(data: data, points: pt, scale: scale)
        }
    }

    @Test func physicalDotSpacingTracksStrokeThicknessAtOneCellWidth() throws {
        let bytes = try Fixture.font()
        // Pinned Ghostty sprites for JetBrains Mono at 20 and 20.5 points.
        let fixtures: [(CGFloat, Int, Range<Int>, [UInt8], [UInt8])] = [
            (20, 26, 23..<24, [0,31,0,0,31,0,0,31,0,0,31,0], [31,255,31,31,255,31,31,255,31,31,255,31]),
            (20.5, 27, 24..<26, [0,0,63,63,0,0,0,0,63,63,0,0], [0,63,255,255,63,0,0,63,255,255,63,0])
        ]
        for (pt, height, stroke, edge, center) in fixtures {
            let font = try PhysicalFont(data: bytes, points: pt, scale: 1)
            try #require(font.width == 12 && font.height == height && font.underline == stroke)
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:4m \u{1b}[2;1H\u{1b}[4:5m ") { x, y in
                let a: UInt8
                if y < height && x < 12 && stroke.contains(y) {
                    a = center[x]
                } else if x < 12 && (y == stroke.lowerBound - 1 || y == stroke.upperBound) {
                    a = edge[x]
                } else if stroke.contains(y - height) && (x < 5 || (10..<15).contains(x)) {
                    a = 255
                } else {
                    a = 0
                }
                return RGB(a, a, a)
            }
        }
    }

    @Test func physicalPaddedStrokesMatchGhosttyAndClipAtViewport() throws {
        for font in try grids() {
            let w = font.width, h = font.height
            let dots: [UInt8] = w == 2 ? [95, 95] : [15, 159, 15]
            for style in [1, 2, 4, 5] {
                let screen = try Screen(font)
                try screen.draw("\u{1b}[?25l\u{1b}[4:\(style)m \u{1b}[3;1H ") { x, y in
                    guard x < w else { return RGB(0, 0, 0) }
                    let row = y >= 2 * h ? y - 2 * h : y
                    let a: UInt8
                    switch style {
                    case 1: a = row == h ? 255 : 0
                    case 2: a = row == h - 2 || row == h ? 255 : 0
                    case 4: a = row == h - 1 || row == h ? dots[x] : 0
                    default: a = row == h && x < w - 1 ? 255 : 0
                    }
                    return RGB(a, a, a)
                }
            }
        }
    }

    @Test func physicalPaddedSingleReplaysAndErasesOnPartialDraws() throws {
        for font in try grids() {
            let screen = try Screen(font)
            func paint(_ text: String, stroke: Bool, blue: Bool) throws {
                try screen.draw(text) { x, y in
                    guard x < font.width, y >= 2 * font.height else { return RGB(0, 0, 0) }
                    if stroke && y == 2 * font.height { return RGB(255, 0, 0) }
                    return RGB(0, 0, blue ? 255 : 0)
                }
            }
            try paint("\u{1b}[?25l\u{1b}[2;1H", stroke: false, blue: false)
            try paint("\u{1b}[4;58:2::255:0:0m \u{1b}[0m\r", stroke: true, blue: false)
            #expect(screen.previous?.layout.rows == [1, 2])
            try paint("\u{1b}[3;1H", stroke: true, blue: false)
            try paint("\u{1b}[48;2;0;0;255m \u{1b}[0m\r", stroke: true, blue: true)
            #expect(screen.previous?.layout.rows == [2])
            try paint("\u{1b}[2;1H", stroke: true, blue: true)
            try paint(" \r", stroke: false, blue: true)
            #expect(screen.previous?.layout.rows == [1, 2])
        }
    }

    @Test func physicalPaddedCursorInvalidatesItsOwnAndNeighborRow() throws {
        for font in try grids() {
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[2;1H") { _, _ in RGB(0, 0, 0) }
            try screen.draw("\u{1b}[4 q\u{1b}[?25h") { x, y in
                x < font.width && y == 2 * font.height ? RGB(0, 255, 0) : RGB(0, 0, 0)
            }
            #expect(screen.previous?.layout.rows == [1, 2])
            try screen.draw("\u{1b}[?25l") { _, _ in RGB(0, 0, 0) }
            #expect(screen.previous?.layout.rows == [1, 2])
        }
    }

    @Test func physicalPaddedCursorReplaysOnDestinationOnlyDamage() throws {
        for font in try grids() {
            let screen = try Screen(font)
            let w = font.width, h = font.height
            try screen.draw("\u{1b}[4 q") { x, y in
                x < w && y == h ? RGB(0, 255, 0) : RGB(0, 0, 0)
            }
            try screen.draw("\u{1b}7\u{1b}[2;1H\u{1b}[48;2;0;0;255m \u{1b}8") { x, y in
                guard x < w && (h..<(2 * h)).contains(y) else { return RGB(0, 0, 0) }
                return y == h ? RGB(0, 255, 0) : RGB(0, 0, 255)
            }
            let prior = try #require(screen.previous)
            var next = try screen.pipeline.capture()
            next.lines[1].selection = 0...0
            let commands = try #require(screen.queue.makeCommandBuffer())
            let selected = try screen.pass.encode(next, atlas: screen.atlas, into: screen.target,
                                                  commands: commands, previous: prior)
            commands.commit()
            commands.waitUntilCompleted()
            try #require(commands.status == .completed)
            #expect(selected.layout.rows == [1])
            let target = screen.target
            var pixels = [UInt8](repeating: 0, count: target.width * target.height * 4)
            target.getBytes(&pixels, bytesPerRow: target.width * 4,
                            from: MTLRegionMake2D(0, 0, target.width, target.height), mipmapLevel: 0)
            let image = Bitmap(width: target.width, height: target.height, rgba: pixels)
            let wrong = (0..<(target.width * target.height)).filter { i in
                let x = i % target.width, y = i / target.width
                let inside = x < w && (h..<(2 * h)).contains(y)
                let color = inside ? (y == h ? RGB(0, 255, 0) : RGB(255, 255, 255)) : RGB(0, 0, 0)
                return image.pixel(x: x, y: y) != color || pixels[i * 4 + 3] != 255
            }
            #expect(wrong.isEmpty, "First pixels \(wrong.prefix(5))")
        }
    }

    /// A bar cursor in the first columns after the grid changed its width, over a faint underline and a wide character.
    /// Each partial redraw must give the pixels of a whole one, also in the padding beside the grid.
    @Test(arguments: [0, 7]) func physicalBarCursorAfterAResizeLeavesNoTrace(_ left: Int) throws {
        for f in try InkFixture.cases() {
            for wide in [false, true] {
                let margins = Margins(left: left, top: 2, right: 5, bottom: 3)
                let screen = try Screen(f.font, margins: margins), whole = try Screen(f.font, margins: margins)
                let text = "\u{1b}[6 q\u{1b}[2;4;58:2::255:0:0m\(wide ? "日" : "gj")p\u{1b}[44m日\u{1b}[0m\r\nline two\u{1b}[H"
                _ = try screen.readback(text)
                _ = try whole.readback(text)
                for (cols, moves) in [(UInt16(6), ["\u{1b}[1;1H", "\u{1b}[1;2H", "\u{1b}[1;1H", "\u{1b}[?25l"]),
                                      (UInt16(9), ["\u{1b}[?25h", "\u{1b}[1;2H", "\u{1b}[1;1H", "\u{1b}[2;1H"])] {
                    try screen.resize(cols: cols)
                    try whole.resize(cols: cols)
                    _ = try screen.readback("")
                    for move in moves {
                        let partial = try screen.readback(move)
                        let row = move == "\u{1b}[2;1H" ? 1 : 0
                        let col = move == "\u{1b}[1;2H" && !wide ? 1 : 0
                        let x = left + max(0, col * f.w - 1), y = margins.top + row * f.h + f.h / 2
                        let visible = move != "\u{1b}[?25l"
                        #expect((partial.pixel(x: x, y: y) == RGB(0, 255, 0)) == visible, "\(x), \(y), \(cols) columns")
                        #expect((screen.previous?.layout.rows.count ?? 3) < 3, "Every row was drawn again")
                        whole.core.write(Array(move.utf8))
                        let full = try whole.fullRedraw()
                        let places = 0..<(full.width * full.height)
                        let wrong = places.filter { partial.rgba[(4 * $0)..<(4 * $0 + 4)] != full.rgba[(4 * $0)..<(4 * $0 + 4)] }
                        let first = wrong.prefix(4).map { [$0 % full.width, $0 / full.width] }
                        #expect(first.isEmpty, "\(f.points) pt at \(f.scale)x, \(cols) columns, wide \(wide), \(move.dropFirst())")
                    }
                }
            }
        }
    }
}
