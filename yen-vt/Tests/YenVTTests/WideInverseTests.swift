import CoreGraphics
import Testing
@testable import YenVT

struct WideInverseTests {
    @Test func selectionIgnoresALateInverseOnTheTrailingHalf() throws {
        let grids = try InkFixture.cases().filter { $0.points == 13 }
        try #require(grids.map(\.scale).sorted() == [1, 2])
        for grid in grids {
            let font = try #require(FontSpec(face: grid.data, size: CGFloat(grid.points * grid.scale)))
            let text = "#\u{fe0f}"
            let mixed = "#\u{1b}[7;38;2;255;0;0m\u{fe0f}"
            let output = "\u{1b}[?25l" + mixed + "\u{1b}[0m"
            var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                           font: font, identity: Fixture.identity)
            config.initialCellPixels = (UInt32(grid.w), UInt32(grid.h))
            let pane = try Pane(configuration: config, sink: EventRecorder().sink)
            defer { #expect(pane.close() != nil) }
            try #require(waitUntil { pane.title == "ready" })
            let original = try pane.capture()
            let screen = try PhysicalDoubleUnderlineTests.Screen(grid.font)
            let red = RGB(255, 0, 0)
            let trailing = 2 * grid.w - 1
            try #require(original.foreground != red && original.background != red)
            for bitmap in [try pane.draw(original), try screen.readback(original)] {
                #expect(bitmap.pixel(x: 0, y: 0) == original.background)
                #expect(bitmap.pixel(x: trailing, y: 0) == red)
            }
            let x = Double(grid.w) - 0.5
            _ = try pane.selectionGesture(.press, x: 0, y: 1, timeNs: 1)
            _ = try pane.selectionGesture(.drag, x: x, y: 1, timeNs: 2)
            let copy = try pane.selectionGesture(.release, x: x, y: 1, timeNs: 3)
            try #require(copy == text)
            let frame = try pane.capture()
            let cells = frame.lines[0].cells
            try #require(frame.lines[0].selection == 0...0)
            try #require(cells[0].wide == 1 && cells[1].wide == 2)
            try #require(cells[0].flags & StyleBit.inverse == 0 && cells[1].flags & StyleBit.inverse != 0)
            for bitmap in [try pane.draw(frame), try screen.readback(frame)] {
                #expect(bitmap.pixel(x: 0, y: 0) == frame.foreground)
                #expect(bitmap.pixel(x: trailing, y: 0) == frame.foreground)
                #expect(bitmap.pixel(x: 2 * grid.w, y: 0) == frame.background)
            }
        }
    }
}
