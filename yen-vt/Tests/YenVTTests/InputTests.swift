// Input through the library's encoders, paste call and selection gesture.
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let alt = UInt16(GHOSTTY_MODS_ALT)

/// Option+A on a US layout: AppKit's text is "å", the unshifted key is "a".
private let optionA = KeyInput(key: GHOSTTY_KEY_A, mods: alt, text: "å", unshifted: 0x61)

@Suite("Keys: synced from the terminal, option-as-alt set again after every sync")
struct KeyTests {
    @Test func optionAsAltSendsEscapePrefix() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), optionAsAlt: .both)
        defer { pane.close() }
        #expect(try pane.send(key: optionA) == Array("\(esc)a".utf8))
        // A second encode syncs again; the setting must survive it.
        #expect(try pane.send(key: optionA) == Array("\(esc)a".utf8))
    }

    @Test func optionAsAltOffSendsText() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), optionAsAlt: .none)
        defer { pane.close() }
        #expect(try pane.send(key: optionA) == Array("å".utf8))
    }

    // Negative control: skip the reapply after the sync and the setting is lost.
    @Test func negativeControlSkippedReapplyLosesOptionAsAlt() throws {
        var switches = PaneTestSwitches()
        switches.reapplyOptionAsAlt = false
        let pane = try Fixture.pane(Fixture.command("sleep 10"), optionAsAlt: .both, switches: switches)
        defer { pane.close() }
        #expect(try pane.send(key: optionA) != Array("\(esc)a".utf8))
    }

    // The encoder reads the terminal's modes: cursor-key application mode
    // (DECCKM) changes the arrow-key bytes without any pane code knowing it.
    @Test func encoderFollowsTerminalModes() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        let up = KeyInput(key: GHOSTTY_KEY_ARROW_UP)
        #expect(try pane.send(key: up) == Array("\(esc)[A".utf8))
        pane.writeOutput("\(esc)[?1h")
        #expect(try pane.send(key: up) == Array("\(esc)OA".utf8))
    }

    // Keys typed through the encoder reach a real shell.
    @Test func typedLineRuns() throws {
        let pane = try Fixture.pane(Fixture.shell())
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("$")) ?? false }
        try pane.type("echo typed-$((6*7))")
        #expect(waitUntil { (try? pane.screenText().contains("typed-42")) ?? false })
    }
}

@Suite("Mouse, focus and paste reach the pty in the modes the program asked for")
struct PointerTests {
    @Test func mouseSgrPress() throws {
        let pane = try readyHexPane("\\e[?1000h\\e[?1006h")
        defer { pane.close() }
        #expect(waitUntil { (try? pane.mode(1006)) ?? false })
        let g = pane.geometry
        try pane.send(mouse: MouseInput(action: .press, button: 1, x: Float(g.cellWidth) * 2.5,
                                        y: Float(g.cellHeight) * 1.5, anyButtonPressed: true))
        let want = hex("\(esc)[<0;3;2M")
        #expect(waitUntil { (try? pane.hexScreen()) == want })
    }

    @Test func mouseUntrackedSendsNothing() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        #expect(try pane.send(mouse: MouseInput(action: .press, button: 1, x: 3, y: 3, anyButtonPressed: true)).isEmpty)
    }

    @Test func focusReportedOnlyInMode1004() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        #expect(try pane.focus(true).isEmpty)
        pane.writeOutput("\(esc)[?1004h")
        #expect(try pane.focus(true) == Array("\(esc)[I".utf8))
        #expect(waitUntil { (try? pane.hexScreen()) == hex("\(esc)[I") })
    }

    @Test func bracketedPaste() throws {
        let pane = try readyHexPane("\\e[?2004h")
        defer { pane.close() }
        #expect(waitUntil { (try? pane.mode(2004)) ?? false })
        #expect(try pane.paste("hi") == .pasted)
        let want = hex("\(esc)[200~hi\(esc)[201~")
        #expect(waitUntil { (try? pane.hexScreen()) == want })
    }

    // An unsafe paste outside bracketed mode needs the host to confirm.
    @Test func unsafePasteNeedsConfirmation() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        #expect(try pane.paste("rm x\n") == .needsConfirmation)
        #expect(try pane.paste("rm x\n", allowUnsafe: true) == .pasted)
        #expect(waitUntil { (try? pane.hexScreen())?.hasPrefix(hex("rm x")) ?? false })
    }
}

@Suite("Selection through the gesture API")
struct SelectionTests {
    @Test func doubleClickSelectsWord() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        pane.writeOutput("alpha bravo charlie")
        let g = pane.geometry
        let x = Double(g.cellWidth) * 8.5
        let y = Double(g.cellHeight) * 0.5
        try pane.selectionGesture(.press, x: x, y: y, timeNs: 1_000_000_000)
        try pane.selectionGesture(.release, x: x, y: y, timeNs: 1_050_000_000)
        let text = try pane.selectionGesture(.press, x: x, y: y, timeNs: 1_100_000_000)
        let clicks = try pane.input.gestureClickCount()
        #expect(clicks == 2, "clicks \(clicks)")
        #expect(text == "bravo")
    }

    @Test func dragSelectsCells() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        pane.writeOutput("alpha bravo charlie")
        let g = pane.geometry
        let y = Double(g.cellHeight) * 0.5
        try pane.selectionGesture(.press, x: Double(g.cellWidth) * 0.2, y: y, timeNs: 1)
        try pane.selectionGesture(.drag, x: Double(g.cellWidth) * 4.8, y: y, timeNs: 2)
        let text = try pane.selectionGesture(.release, x: Double(g.cellWidth) * 4.8, y: y, timeNs: 3)
        #expect(text == "alpha")
        // The render state carries the selection to the drawing.
        let frame = try pane.capture()
        #expect(frame.lines[0].selection == 0...4)
    }
}
