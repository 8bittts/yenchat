// Keys and pointer events that the reference surface handles, sent through PaneView.
// Expected values come from the pinned engine (Surface.zig, key_encode.zig,
// mouse_encode.zig) and from its app view (SurfaceView_AppKit.swift).
import AppKit
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let anywhere = NSRange(location: NSNotFound, length: 0)

@MainActor
@Suite("Input the reference surface handles")
struct ReferenceInputTests {
    private func key(_ code: UInt16, _ flags: NSEvent.ModifierFlags = [], _ text: String, ignoring: String? = nil,
                     type: NSEvent.EventType = .keyDown, repeats: Bool = false) throws -> NSEvent {
        try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags, timestamp: 1,
                                      windowNumber: 0, context: nil, characters: text,
                                      charactersIgnoringModifiers: ignoring ?? text, isARepeat: repeats, keyCode: code))
    }

    /// A pointer event over the middle of a cell.
    private func pointer(_ view: PaneView, _ type: NSEvent.EventType, column: Double, row: Double,
                         _ flags: NSEvent.ModifierFlags = [], time: TimeInterval = 1) throws -> NSEvent {
        let g = view.pane.geometry
        let point = CGPoint(x: (column + 0.5) * Double(g.cellWidth), y: (row + 0.5) * Double(g.cellHeight))
        return try #require(NSEvent.mouseEvent(with: type, location: view.convert(point, to: nil), modifierFlags: flags,
                                               timestamp: time, windowNumber: 0, context: nil, eventNumber: 1,
                                               clickCount: 1, pressure: 1))
    }

    /// Everything the child received before a final "!".
    private func received(_ pane: Pane) throws -> String {
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        return String(try pane.hexScreen().dropLast(2))
    }

    private func check(_ pane: Pane, _ expected: String, _ place: SourceLocation = #_sourceLocation) throws {
        let actual = try received(pane)
        #expect(actual == hex(expected), sourceLocation: place)
    }

    private func checkSelection(_ pane: Pane, _ expected: String?, _ place: SourceLocation = #_sourceLocation) throws {
        let actual = try pane.selectionText()
        #expect(actual == expected, sourceLocation: place)
    }

    private func quiet(_ text: String, cols: UInt16 = 40, rows: UInt16 = 6) throws -> (Pane, PaneView) {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: cols, rows: rows)
        pane.writeOutput(text)
        return (pane, PaneView(pane: pane))
    }

    private func managed(_ pane: Pane) -> PaneView {
        let view = PaneView(pane: pane)
        view.manageFocus { Issue.record("Input failed") }
        view.updateFocus(true)
        #expect(view.becomeFirstResponder())
        return view
    }

    // MARK: option-as-alt
    @Test func optionAsAltKeepsShift() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        pane.optionAsAlt = .both
        PaneView(pane: pane).keyDown(with: try key(0x03, [.option, .shift], "Ï", ignoring: "F"))
        try check(pane, "\(esc)F")
    }

    // Option+E is a dead key on a US layout, so the input method must not see Option when it is Alt.
    @Test func inputMethodSeesTheKeyWithoutOptionAsAlt() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        pane.optionAsAlt = .both
        let view = PaneView(pane: pane)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: [.borderless],
                              backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.contentView = view
        try #require(view.inputContext != nil)
        let method = try #require(class_getInstanceMethod(NSTextInputContext.self,
                                                          #selector(NSTextInputContext.handleEvent(_:))))
        var seen: [NSEvent] = []
        let record: @convention(block) (NSTextInputContext, NSEvent) -> Bool = { _, event in
            seen.append(event)
            return false
        }
        let original = method_setImplementation(method, imp_implementationWithBlock(record))
        defer { imp_removeBlock(method_setImplementation(method, original)) }
        let base = try #require(try key(0x0E, [], "").characters(byApplyingModifiers: []))
        view.keyDown(with: try key(0x0E, .option, "", ignoring: base))
        try #require(seen.count == 1)
        #expect(!seen[0].modifierFlags.contains(.option))
        let characters = seen[0].characters
        #expect(characters == base)
    }

    @Test func optionAsAltReportsTheUntranslatedCodepointInModifyOtherKeys() throws {
        let pane = try readyHexPane("\\e[>4;2m")
        defer { pane.close(grace: 0) }
        pane.optionAsAlt = .both
        PaneView(pane: pane).keyDown(with: try key(0x03, .option, "ƒ", ignoring: "f"))
        pane.writeOutput("\(esc)[>4;0m")
        try check(pane, "\(esc)[27;3;102~")
    }

    // MARK: consumed modifiers
    @Test func optionTextIsPlainTextInTheKittyProtocol() throws {
        let pane = try readyHexPane("\\e[>1u")
        defer { pane.close(grace: 0) }
        PaneView(pane: pane).keyDown(with: try key(0x00, .option, "å", ignoring: "a"))
        try check(pane, "å")
    }

    // MARK: input methods
    @Test func arrowThatCommitsTextStillMovesTheCursor() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.setMarkedText("하", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        view.routeKey(try key(0x7C, .function, "\u{f703}")) { view.insertText("하", replacementRange: anywhere) }
        try check(pane, "하\(esc)[C")
    }

    @Test func committedTextIsSentWithoutTheKeyThatCommittedIt() throws {
        let pane = try readyHexPane("\\e[>8u")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        view.routeKey(try key(0x31, [], " ")) { view.insertText("か", replacementRange: anywhere) }
        pane.writeOutput("\(esc)[<u")
        try check(pane, "か")
    }

    @Test func heldKeyKeepsReachingTheInputMethodWhileComposing() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = managed(pane)
        view.setMarkedText("かな", selectedRange: NSRange(location: 2, length: 0), replacementRange: anywhere)
        view.routeKey(try key(0x33, [], "\u{7f}")) {
            view.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        }
        view.routeKey(try key(0x33, [], "\u{7f}", repeats: true)) {
            view.setMarkedText("", selectedRange: NSRange(location: 0, length: 0), replacementRange: anywhere)
        }
        #expect(!view.hasMarkedText())
        try check(pane, "")
    }

    @Test func surrogateHalvesCommittedApartFormOneCharacter() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        let units = Array("😀".utf16)
        for unit in units {
            view.insertText(NSString(characters: [unit], length: 1), replacementRange: anywhere)
        }
        try check(pane, "😀")
    }

    @Test func tabThatCommitsTextSendsTheText() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        view.routeKey(try key(0x30, [], "\t")) { view.insertText("か", replacementRange: anywhere) }
        try check(pane, "か")
    }

    // MARK: modifiers, key equivalents, focus
    @Test func modifierKeysReachAProgramThatReportsAllKeys() throws {
        let pane = try readyHexPane("\\e[>10u")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        let down = NSEvent.ModifierFlags(rawValue: NSEvent.ModifierFlags.shift.rawValue | 0x02)
        view.flagsChanged(with: try key(0x38, down, "", type: .flagsChanged))
        view.flagsChanged(with: try key(0x38, [], "", type: .flagsChanged))
        pane.writeOutput("\(esc)[<u")
        try check(pane, "\(esc)[57441;2u\(esc)[57441;1:3u")
    }

    @Test func controlSlashIsAKeyEquivalentThatSendsUnderscore() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = managed(pane)
        #expect(view.performKeyEquivalent(with: try key(0x2C, .control, "/")))
        try check(pane, "\u{1f}")
    }

    @Test func losingFocusReleasesTheHeldKey() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close(grace: 0) }
        let view = managed(pane)
        view.keyDown(with: try key(0x7E, .function, "\u{f700}"))
        view.updateFocus(false)
        try check(pane, "\(esc)[1;1:1A\(esc)[1;1:3A")
    }

    // MARK: typing changes the view
    @Test func typingClearsTheSelection() throws {
        let (pane, view) = try quiet("alpha bravo")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0, row: 0))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 5, row: 0))
        view.mouseUp(with: try pointer(view, .leftMouseUp, column: 5, row: 0))
        try #require(try pane.selectionText() != nil)
        view.keyDown(with: try key(0x07, [], "x"))
        try checkSelection(pane, nil)
    }

    @Test func typingScrollsToTheBottom() throws {
        let (pane, view) = try quiet((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        defer { pane.close(grace: 0) }
        try pane.scrollToTop()
        try #require(try pane.capture().text[0] == "row 0")
        view.keyDown(with: try key(0x07, [], "x"))
        #expect(try pane.capture().text.last == "row 39")
    }

    @Test func pasteScrollsToTheBottom() throws {
        let (pane, _) = try quiet((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        defer { pane.close(grace: 0) }
        try pane.scrollToTop()
        #expect(try pane.paste("x") == .pasted)
        #expect(try pane.capture().text.last == "row 39")
    }

    @Test func emptyPasteIsNotAnError() throws {
        let (pane, _) = try quiet("")
        defer { pane.close(grace: 0) }
        #expect(throws: Never.self) { try pane.paste("") }
    }

    @Test func composingClearsTheSelection() throws {
        let (pane, view) = try quiet("alpha bravo")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0, row: 0))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 5, row: 0))
        try #require(try pane.selectionText() != nil)
        view.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        try checkSelection(pane, nil)
    }

    // MARK: mouse reports
    @Test func x10ModeReportsPresses() throws {
        let pane = try readyHexPane("\\e[?9h\\e[?1006h")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 2, row: 1))
        view.mouseUp(with: try pointer(view, .leftMouseUp, column: 2, row: 1))
        try check(pane, "\(esc)[<0;3;2M")
    }

    // A reset of the newest tracking mode turns reports off even if an older mode is still set
    // (stream_handler.zig, setMode), so the pointer must select again.
    @Test func resettingTheNewestTrackingModeSelectsAgain() throws {
        let (pane, view) = try quiet("alpha bravo\(esc)[?1002h\(esc)[?1000h\(esc)[?1000l")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0, row: 0))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 4.3, row: 0))
        try checkSelection(pane, "alpha")
    }

    @Test func dragInsideOneCellReportsOnce() throws {
        let pane = try readyHexPane("\\e[?1002h\\e[?1006h")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 2, row: 1))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 2.2, row: 1))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 3, row: 1))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 3.2, row: 1))
        try check(pane, "\(esc)[<0;3;2M\(esc)[<32;4;2M")
    }

    @Test func reportedPressClearsTheSelection() throws {
        let (pane, view) = try quiet("alpha bravo")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0, row: 0))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 5, row: 0))
        view.mouseUp(with: try pointer(view, .leftMouseUp, column: 5, row: 0))
        try #require(try pane.selectionText() != nil)
        pane.writeOutput("\(esc)[?1000h")
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 2, row: 1, time: 5))
        try checkSelection(pane, nil)
    }

    @Test func programThatCapturesShiftGetsShiftClicks() throws {
        let pane = try readyHexPane("\\e[?1000h\\e[?1006h\\e[>1s")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 2, row: 1, .shift))
        try check(pane, "\(esc)[<4;3;2M")
    }

    @Test func clickInThePaddingReportsTheNearestCell() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = try physicalTestView(pane)
        try #require(view.resizePhysical(columns: 60, rows: 6))
        pane.writeOutput("\(esc)[?1000h\(esc)[?1006h")
        let point = view.convert(CGPoint(x: 1, y: 7.5), to: nil)
        view.mouseDown(with: try #require(NSEvent.mouseEvent(
            with: .leftMouseDown, location: point, modifierFlags: [], timestamp: 1, windowNumber: 0, context: nil,
            eventNumber: 1, clickCount: 1, pressure: 1)))
        try check(pane, "\(esc)[<0;1;1M")
    }

    // MARK: selection
    @Test func shiftClickExtendsTheSelection() throws {
        let (pane, view) = try quiet("alpha bravo charlie")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0, row: 0, time: 1))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 4.3, row: 0, time: 1.1))
        view.mouseUp(with: try pointer(view, .leftMouseUp, column: 4.3, row: 0, time: 1.2))
        try #require(try pane.selectionText() == "alpha")
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 10.3, row: 0, .shift, time: 9))
        try checkSelection(pane, "alpha bravo")
    }

    @Test func optionDragSelectsARectangle() throws {
        let (pane, view) = try quiet("abcdef\r\nghijkl")
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 0.8, row: 0, .option))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 3.3, row: 1, .option))
        try checkSelection(pane, "bcd\nhij")
    }

    @Test func commandTripleClickSelectsTheCommandOutput() throws {
        let (pane, view) = try quiet("\(esc)]133;A\u{7}$ \(esc)]133;B\u{7}ls\r\n\(esc)]133;C\u{7}one\r\ntwo\r\n\(esc)]133;D\u{7}\(esc)]133;A\u{7}$ ")
        defer { pane.close(grace: 0) }
        for n in 0..<3 {
            view.mouseDown(with: try pointer(view, .leftMouseDown, column: 1, row: 1, .command, time: 1 + Double(n) / 10))
            view.mouseUp(with: try pointer(view, .leftMouseUp, column: 1, row: 1, .command, time: 1.05 + Double(n) / 10))
        }
        let output = try pane.selectionText()?.trimmingCharacters(in: .newlines)
        #expect(output == "one\ntwo")
    }

    @Test func dragAboveTheTopScrollsAndExtends() throws {
        let (pane, view) = try quiet((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        defer { pane.close(grace: 0) }
        view.mouseDown(with: try pointer(view, .leftMouseDown, column: 3, row: 2))
        view.mouseDragged(with: try pointer(view, .leftMouseDragged, column: 0, row: -2))
        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline, try pane.capture().text[0] == "row 34" {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        #expect(try pane.capture().text[0] != "row 34")
    }

    // MARK: search
    @Test func matchAcrossASoftWrapIsDrawnAndReadAsOneLine() throws {
        let (pane, _) = try quiet("abcdefneedle", cols: 9)
        defer { pane.close(grace: 0) }
        let result = try pane.search("needle")
        #expect(result.total == 1)
        #expect(result.selectedText == "needle")
        #expect(!result.viewportMatches.isEmpty)
    }
}
