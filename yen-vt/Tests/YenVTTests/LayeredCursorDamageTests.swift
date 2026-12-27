import Metal
import Testing
@testable import YenVT

struct LayeredCursorDamageTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let couple = "\u{1F469}\u{200D}\u{2764}\u{FE0E}\u{200D}\u{1F468}"
    private let lead = "\u{1B}[2;3H", tail = "\u{1B}[2;4H", away = "\u{1B}[2;7H"
    private let blue = "\u{1B}[3;2H\u{1B}[48;2;0;0;255m    \u{1B}[0m"
    private let cyan = "\u{1B}[3;2H\u{1B}[48;2;0;255;255m    \u{1B}[0m"
    private let white = "\u{1B}[3;2H\u{1B}[48;2;255;255;255m    \u{1B}[0m"

    @Test func physicalLayeredEmojiCurlyTrailingCursorDamageAtOneX() throws {
        try exercise(scale: 1)
    }

    @Test func physicalLayeredEmojiCurlyTrailingCursorDamageAtTwoX() throws {
        try exercise(scale: 2)
    }

    private func screen(_ f: InkFixture) throws -> Screen {
        let s = try Screen(f.font)
        try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
        return s
    }

    private func compare(_ actual: Bitmap, _ expected: Bitmap, _ phase: String) throws {
        try #require(actual.width == expected.width && actual.height == expected.height)
        try #require(actual.rgba.count == expected.rgba.count)
        let mismatch = actual.rgba.indices.first { actual.rgba[$0] != expected.rgba[$0] }
        if let i = mismatch {
            let x = (i / 4) % actual.width, y = (i / 4) / actual.width
            let got = actual.rgba[i], wanted = expected.rgba[i]
            Issue.record("\(phase) at (\(x), \(y)) channel \(i % 4) got \(got), expected \(wanted)")
        }
    }

    private func checkRoundTrip(_ before: FrameModel, _ after: FrameModel) {
        #expect(before.cursor == after.cursor)
        #expect(before.lines[1].id == after.lines[1].id)
        #expect(before.lines[1].cells == after.lines[1].cells)
        #expect(before.lines[2].cells != after.lines[2].cells)
        let revised = before.lines.indices.filter { before.lines[$0].revision != after.lines[$0].revision }
        #expect(revised == [1, 2])
    }

    private func selectBelowCursor(_ s: Screen) throws -> Bitmap {
        let previous = try #require(s.previous)
        var frame = try s.pipeline.capture()
        try #require(frame.dirty == "clean" && frame.cursor == previous.layout.frame.cursor)
        try #require(frame.lines == previous.layout.frame.lines)
        try #require(frame.lines[2].selection == nil)
        frame.lines[2].selection = 1...4
        let commands = try #require(s.queue.makeCommandBuffer())
        let next = try s.pass.encode(frame, atlas: s.atlas, into: s.target, commands: commands, previous: previous)
        commands.commit()
        commands.waitUntilCompleted()
        try #require(commands.status == .completed)
        s.previous = next
        let w = s.target.width, h = s.target.height
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        s.target.getBytes(&pixels, bytesPerRow: w * 4, from: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0)
        return Bitmap(width: w, height: h, rgba: pixels)
    }

    private func exercise(scale: Int) throws {
        let grids = try InkFixture.cases()
        let f = try #require(grids.first { $0.points == 13 && $0.scale == scale })
        let live = try screen(f)
        let decorated = lead + "\u{1B}[4:3m\u{1B}[9;58:2::255:0:0m" + couple + "\u{1B}[0m"
        let scene = "\u{1B}[?25h\u{1B}[2 q" + decorated
        let baseline = try live.readback(blue + scene + away)
        let initial = try #require(live.previous?.layout)
        let cells = initial.frame.lines[1].cells
        try #require(cells[2].text.utf8.elementsEqual(couple.utf8))
        try #require(cells[2].wide == 1 && cells[3].wide == 2)
        try #require(StyleBit.underline(cells[2].flags) == 3 && cells[2].flags & StyleBit.strikethrough != 0)
        let layers = initial.batches().filter { $0.color.w == 1 }
        try #require(layers.count == 2, "Requires two intrinsic emoji layers at \(scale)x")
        try #require(layers[0].rect.x == layers[1].rect.x)

        func check(_ phase: String, _ image: Bitmap, background: String, column: Int, rows: [Int]) throws -> Bitmap {
            let layout = try #require(live.previous?.layout)
            let cursor = try #require(layout.frame.cursor)
            try #require(layout.frame.focused && cursor.visible && cursor.y == 1 && cursor.x == column)
            #expect(layout.rows == rows, "\(phase) at \(scale)x")
            let top = try #require(rows.first) * f.h
            let bottom = (try #require(rows.last) + 1) * f.h
            let quads = layout.batches()
            #expect(!quads.isEmpty)
            let outside = quads.filter { Int($0.rect.y) < top || Int($0.rect.y + $0.rect.w) > bottom }
            #expect(outside.isEmpty, "\(phase) at \(scale)x drew outside the expected band")
            let fresh = try screen(f)
            let expected = try fresh.readback(background + scene + "\u{1B}[2;\(column + 1)H")
            try #require(fresh.previous?.layout.rows == [0, 1, 2])
            try compare(image, expected, "\(phase) at \(scale)x")
            return image
        }

        let first = try check("lead", live.readback(lead), background: blue, column: 2, rows: [1, 2])
        let second = try check("tail", live.readback(tail), background: blue, column: 3, rows: [1, 2])
        try compare(second, first, "wide cursor equivalence")

        let paint = "\u{1B}[?25l" + lead + "\u{1B}[38;2;0;0;0;48;2;0;255;0m"
            + "\u{1B}[4:3m\u{1B}[9;58:2::0:0:0m" + couple + "\u{1B}[0m"
        let control = try screen(f).readback(blue + paint)
        try compare(second, control, "cursor-free SGR equivalent")
        let span = (2 * f.w)..<(4 * f.w)
        let intrinsic = (f.h..<(f.h + f.strike)).contains { y in
            span.contains { x in
                let pixel = second.pixel(x: x, y: y)
                return pixel.r != pixel.b
            }
        }
        #expect(intrinsic)
        for x in span {
            #expect(second.pixel(x: x, y: f.h) == RGB(0, 255, 0))
            #expect(second.pixel(x: x, y: f.h + f.strike) == RGB(0, 0, 0))
        }

        // Crossing rows dirties both cursor pins for text shaping, even on a round trip.
        let before = try #require(live.previous?.layout.frame)
        let changed = try check("lower row", live.readback(cyan + tail), background: cyan, column: 3, rows: [1, 2])
        let after = try #require(live.previous?.layout.frame)
        checkRoundTrip(before, after)
        let restored = try check("restore blue", live.readback(blue + tail), background: blue, column: 3, rows: [1, 2])
        let back = try #require(live.previous?.layout.frame)
        checkRoundTrip(after, back)
        try compare(restored, second, "tail after lower row round trip")

        // Selecting only the blue spaces exposes the white foreground without changing any revision.
        let clipped = try check("select below", selectBelowCursor(live), background: white, column: 3, rows: [2])
        let cleared = try check("clear selection", live.readback(""), background: blue, column: 3, rows: [2])
        try compare(cleared, second, "tail after clearing lower selection")
        let y = 2 * f.h
        let edgeCoverage: UInt8 = scale == 1 ? 239 : 255
        let residual = 255 - edgeCoverage
        for x in [2 * f.w, 4 * f.w - 1] {
            #expect(baseline.pixel(x: x, y: y) == RGB(edgeCoverage, 0, residual))
            #expect(second.pixel(x: x, y: y) == RGB(0, 0, residual))
            #expect(changed.pixel(x: x, y: y) == RGB(0, residual, residual))
            #expect(clipped.pixel(x: x, y: y) == RGB(residual, residual, residual))
        }
        let capCoverage: UInt8 = scale == 1 ? 0 : 175
        let outer = 255 - capCoverage
        for x in [2 * f.w - 1, 4 * f.w] {
            #expect(changed.pixel(x: x, y: y) == RGB(0, outer, outer))
            #expect(clipped.pixel(x: x, y: y) == RGB(outer, outer, outer))
        }
        let moved = try check("away", live.readback(away), background: blue, column: 6, rows: [1, 2])
        try compare(moved, baseline, "restored emoji and decorations")
        let direct = try check("direct tail", live.readback(tail), background: blue, column: 3, rows: [1, 2])
        try compare(direct, control, "tail without a preceding lead cursor")
    }
}
