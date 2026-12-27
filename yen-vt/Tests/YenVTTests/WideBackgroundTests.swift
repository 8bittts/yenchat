import CoreGraphics
import Testing
@testable import YenVT

struct WideBackgroundTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen

    private let start = "\u{1b}[?25l\u{1b}[H\u{1b}[0m\u{1b}[2K"
    private let red = "\u{1b}[48;2;255;0;0m"
    private let blue = "\u{1b}[48;2;0;0;255m"
    private var split: String { red + "#" + blue + "\u{FE0F}" }

    @Test func latePresentationSelectorKeepsTheSpacerBackground() throws {
        for grid in try grids() {
            let screen = try Screen(grid.font)
            try screen.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let left = try screen.readback(start + red + "#\u{FE0F}")
            let right = try screen.readback(start + blue + "#\u{FE0F}")
            let mixed = try screen.readback(start + split)
            let cells = try #require(screen.previous?.layout.frame.lines[0].cells)
            try #require(cells[0].wide == 1 && cells[1].wide == 2)
            try #require(cells[0].background == RGB(255, 0, 0))
            try #require(cells[1].background == RGB(0, 0, 255))
            try compare(grid, left, right, mixed)
        }
    }

    @Test func coreGraphicsKeepsTheSpacerBackgroundBehindVisibleInk() throws {
        for grid in try grids() {
            let screen = try Screen(grid.font)
            try screen.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let face = try #require(FontSpec(face: grid.data, size: CGFloat(grid.points * grid.scale)))
            let drawer = CoreGraphicsDrawer(font: face)
            func draw(_ output: String) throws -> Bitmap {
                screen.core.write(Array((start + output).utf8))
                let frame = try screen.pipeline.capture()
                return try render(frame, images: [:], drawer: drawer, scale: 1)
            }
            try compare(grid, draw(red + "#\u{FE0F}"), draw(blue + "#\u{FE0F}"), draw(split))
        }
    }

    @Test func wideSpacerRedrawRestoresTheGlyphAfterTheBlockCursorMoves() throws {
        for grid in try grids() {
            let screen = try Screen(grid.font)
            try screen.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let cursor = "\u{1B}[?25h\u{1B}[2 q"
            let away = "\u{1B}[1;6H"
            let tail = "\u{1B}[1;2H"
            let scene = start + split + cursor
            let before = try screen.readback(start + red + "#\u{FE0F}" + cursor + away)
            var frames: [Bitmap] = []
            for (step, position) in [(scene + away, away), (tail, tail), (away, away)] {
                let updated = try screen.readback(step)
                #expect(screen.previous?.layout.rows == [0])
                let fresh = try Screen(grid.font)
                try fresh.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
                let expected = try fresh.readback(scene + position)
                try #require(fresh.previous?.layout.rows == [0, 1, 2])
                #expect(updated.rgba.elementsEqual(expected.rgba))
                frames.append(updated)
            }
            #expect(!frames[0].rgba.elementsEqual(before.rgba))
            #expect(!frames[0].rgba.elementsEqual(frames[1].rgba))
            #expect(frames[0].rgba.elementsEqual(frames[2].rgba))
        }
    }

    private func grids() throws -> [InkFixture] {
        let grids = try InkFixture.cases().filter { $0.points == 13 }
        try #require(grids.map(\.scale).sorted() == [1, 2])
        return grids
    }

    private func compare(_ grid: InkFixture, _ left: Bitmap, _ right: Bitmap, _ mixed: Bitmap) throws {
        var exposed = 0
        var ink = 0
        var wrong = 0
        for y in 0..<grid.h {
            for x in 0..<(2 * grid.w) {
                let a = left.pixel(x: x, y: y)
                let b = right.pixel(x: x, y: y)
                if a != RGB(255, 0, 0) && b != RGB(0, 0, 255) { ink += 1 }
                if x >= grid.w && a != b { exposed += 1 }
                if mixed.pixel(x: x, y: y) != (x < grid.w ? a : b) { wrong += 1 }
            }
        }
        try #require(exposed > 0 && ink > 0)
        #expect(wrong == 0, "Scale \(grid.scale), \(exposed) exposed spacer pixels")
    }
}
