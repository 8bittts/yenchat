// The pointer as the reference surface handles it, at the pane interface.
// Expected values come from the pinned engine: Surface.zig (mouseButtonCallback, cursorPosCallback,
// selectionScrollTick), input/mouse_encode.zig and terminal/SelectionGesture.zig.
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let left = GHOSTTY_MOUSE_BUTTON_LEFT.rawValue
private let shift = UInt16(GHOSTTY_MODS_SHIFT)
private let alt = UInt16(GHOSTTY_MODS_ALT)
private let command = UInt16(GHOSTTY_MODS_SUPER)

@Suite("The pointer reports to the program or selects")
struct PanePointerTests {
    private func pane(_ text: String = "alpha bravo", rows: UInt16 = 6) throws -> Pane {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 40, rows: rows)
        pane.writeOutput(text)
        return pane
    }

    /// Cell units; 0.5 is the middle of the first cell.
    private func move(_ pane: Pane, _ column: Double, _ row: Double = 0.5, mods: UInt16 = 0) throws {
        let g = pane.geometry
        try pane.movePointer(x: column * Double(g.cellWidth), y: row * Double(g.cellHeight), mods: mods)
    }

    private func drag(_ pane: Pane, from: Double, to: Double, _ row: Double = 0.5, mods: UInt16 = 0,
                      at seconds: Double = 1) throws {
        try move(pane, from, mods: mods)
        _ = try pane.press(left, down: true, mods: mods, timeNs: UInt64(seconds * 1e9))
        try move(pane, to, row, mods: mods)
    }

    private func click(_ pane: Pane, _ column: Double, _ row: Double = 0.5, times: Int = 1, mods: UInt16 = 0,
                       gap: Double = 0.1, at seconds: Double = 1) throws {
        try move(pane, column, row, mods: mods)
        for n in 0..<times {
            _ = try pane.press(left, down: true, mods: mods, timeNs: UInt64((seconds + Double(n) * gap) * 1e9))
            _ = try pane.press(left, down: false, mods: mods)
        }
    }

    private func checkSelection(_ pane: Pane, _ expected: String?, _ place: SourceLocation = #_sourceLocation) throws {
        let actual = try pane.selectionText()
        #expect(actual == expected, sourceLocation: place)
    }

    /// The bytes a program that asked for `modes` receives.
    private func reports(_ modes: String, settings: InputSettings = InputSettings(),
                         _ body: (Pane) throws -> Void) throws -> String {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        pane.inputSettings = settings
        pane.writeOutput(modes)
        try body(pane)
        pane.writeOutput("\(esc)[?9l\(esc)[?1000l\(esc)[?1002l\(esc)[?1003l")
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        return String(try pane.hexScreen().dropLast(2))
    }

    // MARK: reports
    @Test func x10ModeReportsOnlyPresses() throws {
        let bytes = try reports("\(esc)[?9h\(esc)[?1006h") { try click($0, 2.5, 1.5) }
        #expect(bytes == hex("\(esc)[<0;3;2M"))
    }

    @Test func aPressAndItsReleaseAreReported() throws {
        let bytes = try reports("\(esc)[?1000h\(esc)[?1006h") { try click($0, 2.5, 1.5) }
        #expect(bytes == hex("\(esc)[<0;3;2M\(esc)[<0;3;2m"))
    }

    // Resetting any tracking mode ends the tracking, whatever other modes stay set (termio/stream_handler.zig setMode).
    @Test(arguments: [("1000h 1002h 1002l", false), ("1002h 1000h 1002l", false), ("1000h 1003h 1003l 1002h", true)])
    func theLastChangeOfATrackingModeCounts(_ modes: String, _ tracks: Bool) throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        pane.writeOutput(modes.split(separator: " ").map { "\(esc)[?\($0)" }.joined())
        try drag(pane, from: 0.1, to: 4.9)
        try checkSelection(pane, tracks ? nil : "alpha")
    }

    // The same rule holds for the format: a reset goes back to the first one.
    @Test func theLastChangeOfAFormatCounts() throws {
        let bytes = try reports("\(esc)[?9h\(esc)[?1006h\(esc)[?1015h\(esc)[?1015l") { try click($0, 2.5, 1.5) }
        #expect(bytes == hex("\(esc)[M #\""))
    }

    @Test func aDragInsideOneCellReportsOnce() throws {
        let bytes = try reports("\(esc)[?1002h\(esc)[?1006h") { pane in
            try move(pane, 2.5, 1.5)
            _ = try pane.press(left, down: true, mods: 0)
            for column in [2.7, 3.5, 3.7] { try move(pane, column, 1.5) }
        }
        #expect(bytes == hex("\(esc)[<0;3;2M\(esc)[<32;4;2M"))
    }

    @Test func motionReportsTheFirstPressedButton() throws {
        let bytes = try reports("\(esc)[?1003h\(esc)[?1006h") { pane in
            try move(pane, 2.5, 1.5)
            _ = try pane.press(GHOSTTY_MOUSE_BUTTON_MIDDLE.rawValue, down: true, mods: 0)
            _ = try pane.press(GHOSTTY_MOUSE_BUTTON_RIGHT.rawValue, down: true, mods: 0)
            try move(pane, 3.5, 1.5)
        }
        #expect(bytes == hex("\(esc)[<35;3;2M\(esc)[<1;3;2M\(esc)[<2;3;2M\(esc)[<34;4;2M"))
    }

    @Test func plainMotionWithShiftIsStillReported() throws {
        let bytes = try reports("\(esc)[?1003h\(esc)[?1006h") { try move($0, 2.5, 1.5, mods: shift) }
        #expect(bytes == hex("\(esc)[<39;3;2M"))
    }

    @Test func thePaddingShiftsTheReportedCell() throws {
        let bytes = try reports("\(esc)[?1000h\(esc)[?1006h") { pane in
            let g = pane.geometry
            pane.area = PaneArea(width: g.widthPixels + 9, height: g.heightPixels + 11, left: 4, top: 5)
            try pane.movePointer(x: 1, y: 2, mods: 0)
            _ = try pane.press(left, down: true, mods: 0)
            // The last pixel of the first cell.
            try pane.movePointer(x: Double(g.cellWidth) + 3, y: Double(g.cellHeight) + 4, mods: 0)
            _ = try pane.press(left, down: false, mods: 0)
            try pane.movePointer(x: Double(g.widthPixels) + 8, y: Double(g.heightPixels) + 10, mods: 0)
            _ = try pane.press(left, down: false, mods: 0)
        }
        #expect(bytes == hex("\(esc)[<0;1;1M\(esc)[<0;1;1m\(esc)[<0;80;24m"))
    }

    @Test func aReportedPressClearsTheSelectionAndTheGesture() throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        try drag(pane, from: 0.1, to: 4.9)
        try checkSelection(pane, "alpha")
        pane.writeOutput("\(esc)[?1000h")
        #expect(try pane.press(left, down: true, mods: 0))
        try checkSelection(pane, nil)
        pane.writeOutput("\(esc)[?1000l")
        try move(pane, 9)
        try checkSelection(pane, nil)
    }

    // MARK: Shift
    @Test func pressingShiftDuringAReportedClickStillReportsTheRelease() throws {
        var settings = InputSettings()
        settings.shiftCapture = .never
        let bytes = try reports("\(esc)[?1000h\(esc)[?1006h", settings: settings) { pane in
            try move(pane, 2.5, 1.5)
            _ = try pane.press(left, down: true, mods: 0)
            _ = try pane.press(left, down: false, mods: shift)
        }
        #expect(bytes == hex("\(esc)[<0;3;2M\(esc)[<4;3;2m"))
    }

    @Test func releasingShiftDuringSelectionKeepsTheDragAndReleaseLocal() throws {
        var settings = InputSettings()
        settings.shiftCapture = .never
        let bytes = try reports("\(esc)[?1002h\(esc)[?1006h", settings: settings) { pane in
            try move(pane, 2.5, 1.5, mods: shift)
            _ = try pane.press(left, down: true, mods: shift)
            try move(pane, 3.5, 1.5)
            _ = try pane.press(left, down: false, mods: 0)
        }
        #expect(bytes.isEmpty)
    }

    @Test(arguments: [true, false])
    func aReportedRightButtonPreservesALocalLeftDrag(rightFirst: Bool) throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        pane.inputSettings.shiftCapture = .never
        pane.writeOutput("\(esc)[?1002h\(esc)[?1006h")
        let right = GHOSTTY_MOUSE_BUTTON_RIGHT.rawValue
        try move(pane, 0.1)
        if rightFirst { #expect(try pane.press(right, down: true, mods: 0)) }
        _ = try pane.press(left, down: true, mods: shift)
        if !rightFirst { #expect(try pane.press(right, down: true, mods: 0)) }
        try move(pane, 4.9)
        _ = try pane.press(left, down: false, mods: 0)
        #expect(try pane.press(right, down: false, mods: 0))
        try checkSelection(pane, "alpha")
    }

    private func shiftClick(_ modes: String, _ capture: InputSettings.ShiftCapture) throws -> Bool {
        var settings = InputSettings()
        settings.shiftCapture = capture
        let bytes = try reports("\(esc)[?1000h\(esc)[?1006h" + modes, settings: settings) { pane in
            try move(pane, 2.5, 1.5, mods: shift)
            _ = try pane.press(left, down: true, mods: shift)
        }
        #expect(bytes.isEmpty || bytes == hex("\(esc)[<4;3;2M"))
        return !bytes.isEmpty
    }

    @Test func shiftReachesTheProgramAsTheSettingAndTheProgramAgree() throws {
        let asks = "\(esc)[>1s", refuses = "\(esc)[>0s"
        #expect(try !shiftClick("", .whenRequested))
        #expect(try shiftClick(asks, .whenRequested))
        #expect(try shiftClick("", .unlessRefused))
        #expect(try !shiftClick(refuses, .unlessRefused))
        #expect(try !shiftClick(asks, .never))
        #expect(try shiftClick(refuses, .always))
    }

    @Test func aProgramGetsNothingWhenReportingIsOff() throws {
        var settings = InputSettings()
        settings.reportsMouse = false
        #expect(try reports("\(esc)[?1003h\(esc)[?1006h", settings: settings) { try click($0, 2.5) }.isEmpty)
    }

    @Test func shiftClickMovesTheEndOfTheSelection() throws {
        let pane = try pane("alpha bravo charlie")
        defer { pane.close(grace: 0) }
        try drag(pane, from: 0.1, to: 4.9)
        _ = try pane.press(left, down: false, mods: 0)
        try move(pane, 10.9, mods: shift)
        #expect(try pane.press(left, down: true, mods: shift, timeNs: 9_000_000_000))
        try checkSelection(pane, "alpha bravo")
    }

    @Test func aFastShiftClickIsARepeatClick() throws {
        let pane = try pane("alpha bravo charlie")
        defer { pane.close(grace: 0) }
        try click(pane, 7.5, times: 2)
        try checkSelection(pane, "bravo")
        try move(pane, 7.5, mods: shift)
        #expect(try !pane.press(left, down: true, mods: shift, timeNs: 1_200_000_000))
        try checkSelection(pane, "alpha bravo charlie")
    }

    // MARK: selection
    @Test func aClickClearsAndADragBackToItsStartSelectsNothing() throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        try drag(pane, from: 0.1, to: 4.9)
        try move(pane, 0.1)
        try checkSelection(pane, nil)
        try move(pane, 4.9)
        try checkSelection(pane, "alpha")
        _ = try pane.press(left, down: false, mods: 0)
        try checkSelection(pane, "alpha")
        try click(pane, 8.5, at: 9)
        try checkSelection(pane, nil)
    }

    @Test func thePaddingShiftsTheSelection() throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        let g = pane.geometry
        pane.area = PaneArea(width: g.widthPixels + 60, height: g.heightPixels + 60, left: 30, top: 30)
        let cell = Double(g.cellWidth)
        try pane.movePointer(x: 30 + 0.1 * cell, y: 35, mods: 0)
        _ = try pane.press(left, down: true, mods: 0)
        try pane.movePointer(x: 30 + 4.9 * cell, y: 35, mods: 0)
        try checkSelection(pane, "alpha")
    }

    @Test func optionDragSelectsARectangle() throws {
        let pane = try pane("abcdef\r\nghijkl")
        defer { pane.close(grace: 0) }
        try drag(pane, from: 1.1, to: 3.9, 1.5, mods: alt)
        try checkSelection(pane, "bcd\nhij")
    }

    @Test func commandTripleClickSelectsTheCommandOutput() throws {
        let pane = try pane("\(esc)]133;A\u{7}$ \(esc)]133;B\u{7}ls\r\n\(esc)]133;C\u{7}one\r\ntwo\r\n"
            + "\(esc)]133;D\u{7}\(esc)]133;A\u{7}$ ")
        defer { pane.close(grace: 0) }
        try click(pane, 1.5, 1.5, times: 3, mods: command)
        let output = try pane.selectionText()?.trimmingCharacters(in: .newlines)
        #expect(output == "one\ntwo")
        try click(pane, 1.5, 1.5, times: 3, at: 9)
        let line = try pane.selectionText()?.trimmingCharacters(in: .newlines)
        #expect(line == "one")
    }

    @Test func theWordCharactersAreASetting() throws {
        let pane = try pane("one-two three")
        defer { pane.close(grace: 0) }
        try click(pane, 1.5, times: 2)
        try checkSelection(pane, "one-two")
        pane.inputSettings.wordBoundaries = [0, 0x20, 0x2D]
        try click(pane, 1.5, times: 2, at: 9)
        try checkSelection(pane, "one")
    }

    @Test func theClickIntervalIsASetting() throws {
        let pane = try pane()
        defer { pane.close(grace: 0) }
        try click(pane, 1.5, times: 2, gap: 0.8)
        try checkSelection(pane, nil)
        pane.inputSettings.clickIntervalNs = 900_000_000
        try click(pane, 1.5, times: 2, gap: 0.8, at: 9)
        try checkSelection(pane, "alpha")
    }

    // MARK: autoscroll
    @Test func aDragHeldAboveTheTopScrollsAndExtendsUntilTheRelease() throws {
        let pane = try pane((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        defer { pane.close(grace: 0) }
        try #require(try pane.capture().text[0] == "row 34")
        try move(pane, 3.5, 2.5)
        _ = try pane.press(left, down: true, mods: 0)
        try move(pane, 0.1, -2)
        #expect(waitUntil { (try? pane.capture().text[0]) == "row 0" })
        #expect(try pane.selectionText()?.hasPrefix("row 0\nrow 1\n") == true)
        _ = try pane.press(left, down: false, mods: 0)
        try pane.scrollToBottom()
        usleep(100_000)
        #expect(try pane.capture().text[0] == "row 34")
    }

    @Test func aDragHeldBelowTheBottomScrollsDown() throws {
        let pane = try pane((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        defer { pane.close(grace: 0) }
        try pane.scrollToTop()
        try drag(pane, from: 0.1, to: 3, 9)
        #expect(waitUntil { (try? pane.capture().text[0]) == "row 34" })
    }
}
