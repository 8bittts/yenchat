import CoreGraphics
import Testing
@testable import YenVT

struct WideLeadTests {
    @Test func selectingOnlyTheWideLeaderPaintsTheWholeCharacter() throws {
        let grids = try InkFixture.cases().filter { $0.points == 13 }
        try #require(grids.map(\.scale).sorted() == [1, 2])
        for grid in grids {
            let face = try #require(FontSpec(face: grid.data, size: CGFloat(grid.points * grid.scale)))
            let character = "#\u{FE0F}"
            let output = "\u{1b}[?25l" + character
            var config = PaneConfiguration(launch: Fixture.hexEcho(query: output), cols: 9, rows: 3,
                                           font: face, identity: Fixture.identity)
            config.initialCellPixels = (UInt32(grid.w), UInt32(grid.h))
            let pane = try Pane(configuration: config, sink: EventRecorder().sink)
            defer { #expect(pane.close() != nil) }
            try #require(waitUntil { pane.title == "ready" })
            let original = try pane.capture()
            try #require(original.lines[0].cells.prefix(2).map(\.wide) == [1, 2])
            let unselected = try pane.draw(original)
            let x = Double(grid.w) - 0.5
            _ = try pane.selectionGesture(.press, x: 0, y: 1, timeNs: 1)
            _ = try pane.selectionGesture(.drag, x: x, y: 1, timeNs: 2)
            let copy = try pane.selectionGesture(.release, x: x, y: 1, timeNs: 3)
            try #require(copy == character)
            let selected = try pane.capture()
            try #require(selected.lines[0].selection == 0...0)
            var both = original
            both.lines[0].selection = 0...1
            let reference = try pane.draw(both)
            try #require(!reference.rgba.elementsEqual(unselected.rgba))
            var lead = original
            lead.lines[0].selection = 0...0
            let limited = try pane.draw(lead)
            let dragged = try pane.draw(selected)
            #expect(limited.rgba.elementsEqual(reference.rgba), "Leading cell at \(grid.scale)x")
            #expect(dragged.rgba.elementsEqual(reference.rgba), "Drag at \(grid.scale)x")
        }
    }
}
