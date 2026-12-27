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

    @Test func tabThatCommitsTextSendsTheText() throws {
        let pane = try readyHexPane("")
        defer { pane.close(grace: 0) }
        let view = PaneView(pane: pane)
        view.setMarkedText("か", selectedRange: NSRange(location: 1, length: 0), replacementRange: anywhere)
        view.routeKey(try key(0x30, [], "\t")) { view.insertText("か", replacementRange: anywhere) }
        try check(pane, "か")
    }
}
