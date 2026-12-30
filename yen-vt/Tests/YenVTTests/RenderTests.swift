// Render state to an offscreen bitmap: update, draw, clean; row identity and
// dirty flags; render holds with a host timeout; frames compared with the
// library's own text of the screen.
import CoreGraphics
import Foundation
import Testing
@testable import YenVT

private let esc = "\u{1b}"

/// The frame's rows must equal the formatter's text of the same screen.
func frameMatchesScreen(_ frame: FrameModel, _ screen: String) -> Bool {
    var lines = screen.components(separatedBy: "\n")
    while lines.count < frame.rows { lines.append("") }
    return frame.text == Array(lines.prefix(frame.rows))
}

func saveEvidence(_ bitmap: Bitmap, _ name: String) throws {
    guard let dir = Fixture.evidence else { return }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try bitmap.writePNG(to: dir.appendingPathComponent(name))
}

/// Whether any pixel inside the cell differs from the background.
func cellHasInk(_ bitmap: Bitmap, _ frame: FrameModel, x: Int, y: Int) -> Bool {
    for py in (y * frame.cellHeight)..<((y + 1) * frame.cellHeight) {
        for px in (x * frame.cellWidth)..<((x + 1) * frame.cellWidth) where bitmap.pixel(x: px, y: py) != frame.background {
            return true
        }
    }
    return false
}

@Suite("Frames from the render state")
struct FrameTests {
    @Test func shellOutputIsDrawn() throws {
        let pane = try Fixture.pane(Fixture.shell(), cols: 40, rows: 8)
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("$")) ?? false }
        try pane.type("echo drawn")
        #expect(waitUntil { (try? pane.screenText().components(separatedBy: "\n").contains("drawn")) ?? false })
        let frame = try pane.capture()
        let screen = try pane.screenText()
        #expect(frameMatchesScreen(frame, screen))
        let row = try #require(frame.text.firstIndex(of: "drawn"))
        let bitmap = try pane.draw(frame)
        #expect(bitmap.width == 40 * frame.cellWidth)
        #expect(cellHasInk(bitmap, frame, x: 0, y: row))
        #expect(!cellHasInk(bitmap, frame, x: 30, y: row))
        try saveEvidence(bitmap, "shell-echo.png")
    }

    // Negative control: one changed cell makes the comparison fail.
    @Test func negativeControlChangedCellIsCaught() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        pane.writeOutput("compare me")
        var frame = try pane.capture()
        #expect(frameMatchesScreen(frame, try pane.screenText()))
        frame.lines[0].cells[3].text = "X"
        #expect(!frameMatchesScreen(frame, try pane.screenText()))
    }

    @Test func colorsAndAttributesReachTheBitmap() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        pane.writeOutput("\(esc)[41m  \(esc)[0m\(esc)[1;32mOK\(esc)[0m")
        let frame = try pane.capture()
        #expect(frame.lines[0].cells[0].background != nil)
        #expect(frame.lines[0].cells[2].flags & 0x1 != 0)
        let bitmap = try pane.draw(frame)
        let bg = try #require(frame.lines[0].cells[0].background)
        #expect(bitmap.pixel(x: frame.cellWidth / 2, y: frame.cellHeight / 2) == bg)
        try saveEvidence(bitmap, "colors.png")
    }

    @Test func wideAndCombiningCellsComeFromTheLibrary() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        pane.writeOutput("界e\u{301}")
        let frame = try pane.capture()
        #expect(frame.lines[0].cells[0].wide == 1)
        #expect(frame.lines[0].cells[1].wide == 2)
        #expect(frame.lines[0].cells[2].text == "e\u{301}")
    }

    @Test func issue15462PreservesLongCellsWhenWideningWithoutReflow() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 10, rows: 2)
        defer { pane.close() }
        // Ghostty's PageList regression writes the longest clusters before filling the gaps.
        let lengths = [52, 64, 52, 64, 52, 64, 52, 64, 48]
        let cells = lengths.map { "a" + String(repeating: "\u{301}", count: $0) }
        var stream = "\(esc)[?7l"
        for x in [1, 3, 5, 7, 0, 2, 4, 6, 8] {
            stream += "\(esc)[1;\(x + 1)H" + cells[x]
        }
        pane.writeOutput(stream)
        try #require(try !pane.mode(7))
        for width in [10, 300] {
            if width == 300 { try pane.resize(cols: 300, rows: 2) }
            let frame = try pane.capture()
            #expect(frame.cols == width)
            try #require(frame.lines.count == 2)
            try #require(frame.lines[0].cells.count == width)
            for x in cells.indices {
                #expect(frame.lines[0].cells[x].text.utf8.elementsEqual(cells[x].utf8))
            }
            #expect(frameMatchesScreen(frame, try pane.screenText()))
        }
    }

    // Row identity and dirty flags: an unchanged screen reuses every row;
    // a change rebuilds only the rows it touched.
    @Test func rowCacheFollowsDirtyRows() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        pane.writeOutput("one\r\ntwo\r\nthree")
        let first = try pane.capture()
        #expect(first.rowsRebuilt == 6)
        let second = try pane.capture()
        #expect(second.dirty == "clean")
        #expect(second.rowsReused == 6)
        #expect(second.rowsRebuilt == 0)
        pane.writeOutput("\r\nfour")
        let third = try pane.capture()
        #expect(third.rowsRebuilt >= 1)
        #expect(third.rowsRebuilt < 6)
        #expect(frameMatchesScreen(third, try pane.screenText()))
    }

    @Test func cursorComesFromTheRenderState() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        pane.writeOutput("ab\r\ncd")
        let frame = try pane.capture()
        #expect(frame.cursor?.x == 2)
        #expect(frame.cursor?.y == 1)
    }
}

@Suite("Render holds")
struct RenderHoldTests {
    // DEC mode 2026: the frame shown while held is the one from when the
    // hold began, not the half-written one.
    @Test func holdKeepsThePreviousFrame() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4, holdTimeout: 30)
        defer { pane.close() }
        pane.writeOutput("before")
        _ = try pane.capture()
        pane.writeOutput("\(esc)[?2026h\(esc)[2J\(esc)[Hhalf")
        let held = try pane.capture()
        #expect(pane.renderHoldActive)
        #expect(held.held)
        #expect(held.text[0] == "before")
        pane.writeOutput("-done\(esc)[?2026l")
        let after = try pane.capture()
        #expect(!after.held)
        #expect(after.text[0] == "half-done")
    }

    // No host shows a hold, so a synchronized update wakes no host queue.
    @Test func aSynchronizedUpdateTellsTheHostNothing() throws {
        let recorder = EventRecorder()
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4, holdTimeout: 30, recorder: recorder)
        defer { pane.close() }
        pane.writeOutput("before")
        let earlier = recorder.events
        pane.writeOutput("\(esc)[?2026h")
        try #require(pane.renderHoldActive)
        pane.writeOutput("\(esc)[?2026l")
        try #require(!pane.renderHoldActive)
        #expect(recorder.events == earlier)
    }

    // Negative control: without the hold callback the half-written frame shows.
    @Test func negativeControlNoCallbackShowsHalfFrame() throws {
        var switches = PaneTestSwitches()
        switches.registerRenderHold = false
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4, switches: switches)
        defer { pane.close() }
        pane.writeOutput("before")
        _ = try pane.capture()
        pane.writeOutput("\(esc)[?2026h\(esc)[2J\(esc)[Hhalf")
        let frame = try pane.capture()
        #expect(frame.text[0] == "half")
    }

    // The terminal has no clock: the pane ends a hold that outlives its timeout.
    @Test func holdTimesOut() throws {
        let recorder = EventRecorder()
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4, holdTimeout: 0.2, recorder: recorder)
        defer { pane.close() }
        pane.writeOutput("\(esc)[?2026hstuck")
        #expect(pane.renderHoldActive)
        usleep(300_000)
        let frame = try pane.capture()
        #expect(!frame.held)
        #expect(frame.text[0] == "stuck")
        #expect(pane.renderHoldTimeouts == 1)
        #expect(try !pane.mode(2026))
        #expect(recorder.events.contains(.renderHoldTimedOut))
    }
}
