import CoreGraphics
import Testing
@testable import YenVT

struct PhysicalSelectionTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen

    private func selectFirst(_ s: Screen, through x: Double) throws -> String {
        let encoder = try InputEncoder(core: s.core, optionAsAlt: .none)
        let g = s.core.perform { _ in s.core.geometry }
        _ = try encoder.gesture(.press, x: 0, y: 1, timeNs: 1, geometry: g)
        let selection = try #require(try encoder.gesture(.drag, x: x, y: 1, timeNs: 2, geometry: g))
        try s.core.setSelection(selection)
        return try s.core.text(selection: selection)
    }

    @Test func defaultSelectionUsesTerminalColorsOnStyledText() throws {
        let sgr = "\u{1b}[?25l\u{1b}[38;2;255;0;0;48;2;0;0;255m"
        for f in try InkFixture.cases() {
            let mask = try f.reference(88)
            for inverse in ["", "\u{1b}[7m"] {
                let s = try Screen(f.font)
                let original = try s.readback(sgr + inverse + "X\u{1b}[0m")
                let text = try selectFirst(s, through: Double(f.w) - 0.5)
                try #require(text == "X")
                try s.draw("") { x, y in
                    guard x < f.w && y < f.h else { return RGB(0, 0, 0) }
                    let value = 255 - mask[y * f.w + x]
                    return RGB(value, value, value)
                }
                #expect(s.previous?.layout.frame.lines[0].selection == 0...0)
                let actual = try #require(s.previous)
                if actual.layout.frame.dirty == "full" {
                    #expect(actual.layout.rows == [0, 1, 2])
                } else {
                    #expect(actual.layout.rows == [0])
                }
                let next = try s.readback("")
                try #require(s.previous?.layout.rows == [])
                var partial = try s.pipeline.capture()
                try #require(partial.dirty == "clean")
                partial.lines[0].selection = nil
                let cleared = try s.readback(partial)
                #expect(s.previous?.layout.rows == [0])
                #expect(cleared.rgba.elementsEqual(original.rgba))
                let selected = try s.readback("")
                #expect(s.previous?.layout.rows == [0])
                #expect(selected.rgba.elementsEqual(next.rgba))
                try s.core.setSelection(nil)
                let restored = try s.readback("")
                #expect(restored.rgba.elementsEqual(original.rgba))
            }
        }
    }

    @Test func coreGraphicsDefaultSelectionUsesTerminalColors() throws {
        let prefix = "\u{1b}[?25l\u{1b}[H\u{1b}[0m\u{1b}[2K"
        let styled = "\u{1b}[38;2;255;0;0;48;2;0;0;255m"
        let reference = "\u{1b}[38;2;0;0;0;48;2;255;255;255m"
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            let face = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
            let drawer = CoreGraphicsDrawer(font: face)
            func image(_ output: String) throws -> Bitmap {
                s.core.write(Array(output.utf8))
                return try render(s.pipeline.capture(), images: [:], drawer: drawer, scale: 1)
            }
            let expected = try image(prefix + reference + "X")
            for inverse in ["", "\u{1b}[7m"] {
                let original = try image(prefix + styled + inverse + "X")
                try #require(!original.rgba.elementsEqual(expected.rgba))
                let text = try selectFirst(s, through: Double(f.w) - 0.5)
                try #require(text == "X")
                let selected = try image("")
                #expect(selected.rgba.elementsEqual(expected.rgba))
                try s.core.setSelection(nil)
                let restored = try image("")
                #expect(restored.rgba.elementsEqual(original.rgba))
            }
        }
    }

    @Test func selectedWideLeaderAlsoColorsItsSpacer() throws {
        let start = "\u{1b}[?25l\u{1b}[H\u{1b}[0m\u{1b}[2K"
        let styled = "\u{1b}[38;2;255;0;0;48;2;0;0;255m#\u{1b}[48;2;0;255;0m\u{FE0F}"
        let reference = "\u{1b}[38;2;0;0;0;48;2;255;255;255m#\u{FE0F}"
        for f in try InkFixture.cases() where f.points == 13 {
            let s = try Screen(f.font)
            try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let face = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
            let drawer = CoreGraphicsDrawer(font: face)
            func software(_ frame: FrameModel) throws -> Bitmap {
                try render(frame, images: [:], drawer: drawer, scale: 1)
            }
            let expected = try s.readback(start + reference)
            let control = try software(s.pipeline.capture())
            let original = try s.readback(start + styled)
            try #require(!expected.rgba.elementsEqual(original.rgba))
            var frame = try s.pipeline.capture()
            try #require(frame.lines[0].cells.prefix(2).map(\.wide) == [1, 2])
            try #require(frame.lines[0].cells[1].background == RGB(0, 255, 0))
            func checkSplit(_ bitmap: Bitmap) {
                #expect(bitmap.pixel(x: 0, y: 0) == RGB(0, 0, 255))
                #expect(bitmap.pixel(x: 2 * f.w - 1, y: 0) == RGB(0, 255, 0))
            }
            checkSplit(original)
            checkSplit(try software(frame))
            frame.lines[0].selection = 0...0
            let selected = try s.readback(frame)
            #expect(s.previous?.layout.rows == [0])
            #expect(selected.rgba.elementsEqual(expected.rgba))
            let output = try software(frame)
            #expect(output.rgba.elementsEqual(control.rgba))
            let restored = try s.readback("")
            checkSplit(restored)
            checkSplit(try software(s.pipeline.capture()))
            #expect(restored.rgba.elementsEqual(original.rgba))
        }
    }

    @Test func blockCursorCoversAndRestoresBothSelectedCells() throws {
        let output = "\u{1b}[48;2;0;0;255m#\u{1b}[7;38;2;255;0;0m\u{FE0F}\u{1b}[0m"
        let grids = try InkFixture.cases().filter { $0.points == 13 }
        try #require(grids.map(\.scale).sorted() == [1, 2])
        for f in grids {
            let s = try Screen(f.font)
            try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let face = try #require(FontSpec(face: f.data, size: CGFloat(f.points * f.scale)))
            let drawer = CoreGraphicsDrawer(font: face)
            func verify(_ input: String, _ select: Bool, _ left: RGB, _ right: RGB) throws {
                s.core.write(Array(input.utf8))
                var frame = try s.pipeline.capture()
                try #require(frame.lines[0].cells.prefix(2).map(\.wide) == [1, 2])
                if select { frame.lines[0].selection = 0...0 }
                let trailing = 2 * f.w - 1
                let metal = try s.readback(frame)
                #expect(metal.pixel(x: 0, y: 0) == left)
                #expect(metal.pixel(x: trailing, y: 0) == right)
                for scale in [1, 2] {
                    let cpu = try render(frame, images: [:], drawer: drawer, scale: CGFloat(scale))
                    #expect(cpu.pixel(x: 0, y: 0) == left)
                    #expect(cpu.pixel(x: 2 * f.w * scale - 1, y: 0) == right)
                }
            }
            let white = RGB(255, 255, 255), green = RGB(0, 255, 0)
            try verify(output + "\u{1b}[?25h\u{1b}[2 q", true, white, white)
            try verify("\u{1b}[1;2H", true, green, green)
            try #require(s.previous?.layout.frame.cursor?.x == 1)
            try verify("\u{1b}[1;3H", true, white, white)
            try verify("", false, RGB(0, 0, 255), RGB(255, 0, 0))
        }
    }
}
