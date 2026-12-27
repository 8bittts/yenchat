import Foundation
import Testing
@testable import YenVT

struct MixedEmojiTests {
    @Test func mixedEmojiSelectorsKeepTheJoinedGlyphInsideTwoColumns() throws {
        try VTLibrary.bootstrap()
        // The pinned run iterator uses the first selector for presentation, then shapes without VS15/16.
        let joined = "🏃\u{200D}♀\u{200D}➡"
        let mixed = "🏃\u{200D}♀\u{FE0E}\u{200D}➡\u{FE0F}"
        for f in try InkFixture.cases() {
            let grid = Geometry(cols: 10, rows: 4, cellWidth: UInt32(f.w), cellHeight: UInt32(f.h))
            let core = try TerminalCore(geometry: grid, scrollback: .reference, label: "mixed-emoji")
            try core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let pipe = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            core.write(Array("\u{1B}[?25l\r\n->\(mixed)X\r\n->\(joined)X".utf8))
            let frame = try pipe.capture()
            let page = try f.page()
            _ = try page.tile(mixed, flags: 0)
            let quads = try page.layout(frame, previous: nil).batches()
            let neighbor = try page.tile("X", flags: 0)
            func ink(_ text: String, row: Int) throws -> GlyphUpload {
                let cells = frame.lines[row].cells
                try #require(cells[2].text.utf8.elementsEqual(text.utf8))
                #expect(cells[2].wide == 1 && cells[3].wide == 2 && cells[4].text == "X")
                let tile = try page.tile(text, flags: 0, wide: true)
                let upload = try #require(page.pending.first { $0.tile == tile })
                try #require(tile.intrinsicColor && upload.pixels.contains { $0 != 0 })
                #expect(quads.contains { $0.color.w == 1 && $0.origin.x == tile.x && $0.origin.y == tile.y &&
                    $0.rect.x == 2 * f.w + tile.dx && $0.rect.y == row * f.h + tile.dy })
                #expect(quads.contains { $0.color.w == 0 && $0.origin.x == neighbor.x && $0.origin.y == neighbor.y &&
                    $0.rect.x == 4 * f.w + neighbor.dx && $0.rect.y == row * f.h + neighbor.dy })
                let outside = (0..<(tile.width * tile.height)).filter { i in
                    upload.pixels[4 * i + 3] != 0 && (!(0..<(2 * f.w)).contains(i % tile.width + tile.dx)
                        || !(0..<f.h).contains(i / tile.width + tile.dy))
                }.count
                #expect(outside == 0)
                return upload
            }
            let expected = try ink(joined, row: 2)
            let actual = try ink(mixed, row: 1)
            #expect(actual.tile.dx == expected.tile.dx && actual.tile.dy == expected.tile.dy)
            #expect(actual.tile.width == expected.tile.width && actual.tile.height == expected.tile.height)
            #expect(actual.pixels.elementsEqual(expected.pixels))
        }
    }
}
