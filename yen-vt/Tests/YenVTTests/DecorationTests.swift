// The cursor style and blink, underline styles, strikethrough and overline,
// read from the render state and checked in the drawn bitmap. Each check looks
// at which pixels of a cell differ from the background.
import CoreGraphics
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"

/// The inked pixels of cells `x..<x+span` on row `y`, in cell-local pixels.
private func ink(_ b: Bitmap, _ f: FrameModel, x: Int, y: Int, span: Int = 1) -> [(x: Int, y: Int)] {
    var out: [(x: Int, y: Int)] = []
    for py in 0..<f.cellHeight {
        for px in 0..<(f.cellWidth * span) where b.pixel(x: x * f.cellWidth + px, y: y * f.cellHeight + py) != f.background {
            out.append((px, py))
        }
    }
    return out
}

/// Runs of consecutive values, e.g. [1,2,3,7,8] has 2.
private func runs(_ values: [Int]) -> [[Int]] {
    var out: [[Int]] = []
    for v in Set(values).sorted() {
        if let last = out.last?.last, last == v - 1 { out[out.count - 1].append(v) } else { out.append([v]) }
    }
    return out
}

private func cursorPane() throws -> Pane {
    let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 10, rows: 3)
    pane.writeOutput("ab")
    return pane
}

/// The cursor cell's ink after `sequence`, with the pane's focus and blink phase.
private func cursorInk(_ pane: Pane, _ sequence: String) throws -> (FrameModel, [(x: Int, y: Int)]) {
    pane.writeOutput(sequence)
    let frame = try pane.capture()
    let cursor = try #require(frame.cursor)
    return (frame, ink(try pane.draw(frame), frame, x: cursor.x, y: cursor.y))
}

@Suite("Cursor style and blink")
struct CursorStyleTests {
    @Test func blockCursorFillsTheCell() throws {
        let pane = try cursorPane()
        defer { pane.close() }
        let (frame, pixels) = try cursorInk(pane, "\(esc)[2 q")
        #expect(frame.cursor?.style == GHOSTTY_CURSOR_STYLE_BLOCK.rawValue)
        #expect(pixels.count == frame.cellWidth * frame.cellHeight)
    }

    @Test func barCursorCoversOnePixelBeforeTheCell() throws {
        let pane = try cursorPane()
        defer { pane.close() }
        pane.writeOutput("\(esc)[2J\(esc)[6 q")
        let frame = try pane.capture()
        let cursor = try #require(frame.cursor)
        #expect(cursor.style == GHOSTTY_CURSOR_STYLE_BAR.rawValue)
        let image = try pane.draw(frame)
        let x = cursor.x * frame.cellWidth - 1
        for y in 0..<frame.cellHeight {
            let columns = (0..<image.width).filter { image.pixel(x: $0, y: y) != frame.background }
            #expect(columns == [x])
        }
    }

    @Test func underlineCursorIsAThinBottomEdge() throws {
        let pane = try cursorPane()
        defer { pane.close() }
        let (frame, pixels) = try cursorInk(pane, "\(esc)[4 q")
        #expect(frame.cursor?.style == GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue)
        #expect(!pixels.isEmpty)
        #expect(pixels.allSatisfy { $0.y >= frame.cellHeight * 2 / 3 })
        #expect(Set(pixels.map(\.x)).count == frame.cellWidth)
    }

    // Unfocused, every style is drawn as a hollow block, as the reference does.
    @Test func unfocusedCursorIsAHollowBlock() throws {
        let pane = try cursorPane()
        defer { pane.close() }
        _ = try pane.focus(false)
        let (frame, pixels) = try cursorInk(pane, "\(esc)[6 q")
        #expect(!frame.focused)
        let w = frame.cellWidth
        let h = frame.cellHeight
        #expect(pixels.contains { $0.x == 0 && $0.y == h / 2 })
        #expect(pixels.contains { $0.x == w - 1 && $0.y == h / 2 })
        #expect(pixels.contains { $0.x == w / 2 && $0.y == 0 })
        #expect(pixels.contains { $0.x == w / 2 && $0.y == h - 1 })
        #expect(!pixels.contains { $0.x == w / 2 && $0.y == h / 2 })
    }

    // A blinking style is hidden while the blink phase is off; a
    // steady style is not.
    @Test func blinkingCursorFollowsTheBlinkPhase() throws {
        let pane = try cursorPane()
        defer { pane.close() }
        pane.blink.restart(at: .now() - 0.7)
        let (blinking, hidden) = try cursorInk(pane, "\(esc)[1 q")
        #expect(blinking.cursor?.blinking == true)
        #expect(!blinking.cursorBlinkOn)
        #expect(hidden.isEmpty)
        pane.blink.restart()
        let (_, shown) = try cursorInk(pane, "")
        #expect(!shown.isEmpty)
        pane.blink.restart(at: .now() - 0.7)
        let (steady, still) = try cursorInk(pane, "\(esc)[2 q")
        #expect(steady.cursor?.blinking == false)
        #expect(!still.isEmpty)
    }
}

/// Four blank cells with `sgr` on, then the ink of those cells.
private func decoration(_ sgr: String) throws -> (FrameModel, [(x: Int, y: Int)], Bitmap) {
    let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 10, rows: 3)
    defer { pane.close() }
    pane.writeOutput("\(esc)[\(sgr)m    \(esc)[0m")
    let frame = try pane.capture()
    let bitmap = try pane.draw(frame)
    return (frame, ink(bitmap, frame, x: 0, y: 0, span: 4), bitmap)
}

@Suite("Underline, strikethrough and overline")
struct DecorationTests {
    @Test func singleUnderlineIsOneLineBelowTheText() throws {
        let (frame, pixels, _) = try decoration("4")
        #expect(frame.lines[0].cells[0].flags >> 8 & 0x7 == 1)
        #expect(runs(pixels.map(\.y)).count == 1)
        #expect(pixels.allSatisfy { $0.y > frame.cellHeight / 2 })
        #expect(Set(pixels.map(\.x)).count == frame.cellWidth * 4)
    }

    @Test func doubleUnderlineIsTwoLines() throws {
        let (frame, pixels, _) = try decoration("4:2")
        #expect(runs(pixels.map(\.y)).count == 2)
        #expect(pixels.allSatisfy { $0.y > frame.cellHeight / 2 })
    }

    @Test func curlyUnderlineMovesUpAndDown() throws {
        let (frame, pixels, _) = try decoration("4:3")
        #expect(pixels.allSatisfy { $0.y > frame.cellHeight / 2 })
        let lowest = Dictionary(grouping: pixels, by: \.x).mapValues { $0.map(\.y).max() ?? 0 }
        #expect(Set(lowest.values).count >= 2)
        #expect(Set(pixels.map(\.x)).count == frame.cellWidth * 4)
    }

    @Test func dottedAndDashedUnderlinesHaveGaps() throws {
        let (frame, dotted, _) = try decoration("4:4")
        let (_, dashed, _) = try decoration("4:5")
        let dotRuns = runs(dotted.map(\.x))
        let dashRuns = runs(dashed.map(\.x))
        #expect(dotRuns.count >= 4)
        #expect(dashRuns.count >= 2)
        #expect(dashRuns.count < dotRuns.count)
        #expect((dashRuns.map(\.count).max() ?? 0) > (dotRuns.map(\.count).max() ?? 0))
        #expect(dotted.allSatisfy { $0.y > frame.cellHeight / 2 })
    }

    @Test func strikethroughCrossesTheMiddle() throws {
        let (frame, pixels, _) = try decoration("9")
        #expect(!pixels.isEmpty)
        #expect(pixels.allSatisfy { $0.y > frame.cellHeight / 4 && $0.y < frame.cellHeight * 3 / 4 })
        #expect(Set(pixels.map(\.x)).count == frame.cellWidth * 4)
    }

    @Test func overlineIsAtTheTop() throws {
        let (frame, pixels, _) = try decoration("53")
        #expect(!pixels.isEmpty)
        #expect(pixels.allSatisfy { $0.y < frame.cellHeight / 4 })
    }

    // SGR 58 colors the underline and nothing else.
    @Test func underlineColorComesFromTheStyle() throws {
        let (frame, pixels, bitmap) = try decoration("4;58:2::255:0:0")
        #expect(frame.lines[0].cells[0].underlineColor == RGB(255, 0, 0))
        let p = try #require(pixels.first)
        #expect(bitmap.pixel(x: p.x, y: p.y) == RGB(255, 0, 0))
    }

    // Negative control: plain blank cells carry no decoration ink, so each
    // check above sees only what its attribute drew.
    @Test func negativeControlPlainCellsHaveNoDecoration() throws {
        let (_, pixels, _) = try decoration("0")
        #expect(pixels.isEmpty)
    }
}
