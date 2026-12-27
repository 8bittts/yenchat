import Testing
@testable import YenVT

struct PhysicalStyleTests {
    private typealias Screen = PhysicalDoubleUnderlineTests.Screen
    private let black = RGB(0, 0, 0), red = RGB(255, 0, 0), white = RGB(255, 255, 255)
    private let clear = "\u{1b}[?25l\u{1b}[0m\u{1b}[H\u{1b}[2K"

    @Test func overlineUsesInkColorAndClearsAtBothScales() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            let text = clear + "\u{1b}[53;38;2;255;0;0;58:2::0:0:255m \u{1b}[55m "
                + "\u{1b}[0;53m\u{3000}\u{1b}[8mX\u{1b}[0m "
            try s.draw(text) { x, y in
                guard y < f.scale else { return black }
                switch x / f.w {
                case 0: return red
                case 2, 3: return white
                default: return black
                }
            }
            let cells = try #require(s.previous?.layout.frame.lines[0].cells)
            #expect(cells[0].flags == 0x80 && cells[1].flags == 0)
            #expect(cells[2].wide == 1 && cells[3].wide == 2)
            try s.draw(clear) { _, _ in black }
            #expect(s.previous?.layout.rows == [0])
        }
    }

    @Test func blinkTextKeepsOrdinaryInkAndIndependentUnderline() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            let normal = try s.readback(clear + "X\u{1b}[4:2m_\u{1b}[4:3m \u{1b}[0mY")
            let marked = try s.readback(clear + "\u{1b}[5mX\u{1b}[4:2m_\u{1b}[4:3m \u{1b}[25;24mY")
            let cells = try #require(s.previous?.layout.frame.lines[0].cells)
            #expect(cells.prefix(4).map(\.flags) == [0x08, 0x208, 0x308, 0])
            #expect(marked.rgba.elementsEqual(normal.rgba))
        }
    }

    @Test func spacerUsesItsOwnOverlineAndCursorRestoresIt() throws {
        for f in try InkFixture.cases() where f.points == 13 {
            let s = try Screen(f.font)
            try s.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let scene = clear + "#\u{1b}[53;38;2;255;0;0m\u{FE0F}\u{1b}[0m"
            let plain = try s.readback(clear + "#\u{FE0F}")
            let marked = try s.readback(scene)
            let cells = try #require(s.previous?.layout.frame.lines[0].cells)
            try #require(cells[0].wide == 1 && cells[1].wide == 2)
            #expect(cells[0].flags == 0 && cells[1].flags == 0x80)
            var differences = 0
            for y in 0..<marked.height {
                for x in 0..<marked.width where plain.pixel(x: x, y: y) != marked.pixel(x: x, y: y) {
                    #expect(x >= f.w && x < 2 * f.w && y < f.scale)
                    #expect(marked.pixel(x: x, y: y) == red)
                    differences += 1
                }
            }
            #expect(differences == f.w * f.scale)
            let tail = "\u{1b}[2 q\u{1b}[1;2H\u{1b}[?25h"
            let covered = try s.readback(tail)
            let full = try Screen(f.font)
            try full.core.applyStartModes(graphemeClustering: true, cursorBlink: nil)
            let expected = try full.readback(scene + tail)
            #expect(covered.rgba.elementsEqual(expected.rgba))
            #expect(covered.pixel(x: 2 * f.w - 1, y: 0) == black)
            let restored = try s.readback("\u{1b}[?25l")
            #expect(s.previous?.layout.rows == [0])
            #expect(restored.rgba.elementsEqual(marked.rgba))
        }
    }

    @Test func overlineKeepsDoubleCurlyAndDashedUnderlines() throws {
        for f in try InkFixture.cases() {
            let s = try Screen(f.font)
            let row = "\u{1b}[4:2m \u{1b}[4:3m \u{1b}[4:5m "
            let plain = try s.readback(clear + row)
            let marked = try s.readback(clear + "\u{1b}[53m" + row)
            let cells = try #require(s.previous?.layout.frame.lines[0].cells)
            #expect(cells.prefix(3).map(\.flags) == [0x280, 0x380, 0x580])
            for y in 0..<marked.height {
                for x in 0..<marked.width {
                    let expected = y < f.scale && x < 3 * f.w ? white : plain.pixel(x: x, y: y)
                    #expect(marked.pixel(x: x, y: y) == expected)
                }
            }
        }
    }
}
