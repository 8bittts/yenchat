// The input method path of PaneView (NSTextInputClient): marked text stays
// in the view and is drawn at the cursor, and only committed text reaches
// the pty. The methods are called directly on a view that is in no window,
// as AppKit's input context calls them; nothing is posted to the system.
import AppKit
import Testing
@testable import YenVT

private let none = NSRange(location: NSNotFound, length: 0)

@MainActor
@Suite("Input method")
struct InputMethodTests {
    @Test func associatedTextCanOutgrowBothTheInputAndTheKeyBuffer() throws {
        let pane = try readyHexPane("\\e[>31u")
        defer { pane.close() }
        let text = String(repeating: "a", count: 48)
        let values = Array(repeating: "97", count: 48).joined(separator: ":")
        let expected = hex("\u{1B}[97;;\(values)u")
        try pane.send(key: KeyInput(key: usKey("a"), text: text, unshifted: 97))
        #expect(waitUntil { (try? pane.hexScreen()) == expected })
    }

    @Test func longInputMethodCommitsReachTheChildIntact() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        var errors: [String] = []
        view.onError = { errors.append(String(describing: $0)) }
        let short = String(repeating: "家", count: 42)
        var committed = ""
        for text in [short, short + "ab", short + "家", String(repeating: "漢字", count: 50), "z"] {
            view.setMarkedText("ka", selectedRange: NSRange(location: 2, length: 0), replacementRange: none)
            #expect(view.hasMarkedText())
            view.insertText(NSAttributedString(string: text), replacementRange: none)
            #expect(!view.hasMarkedText())
            #expect(try view.refresh().preedit == nil)
            try #require(errors.isEmpty, "Commit of \(text.utf8.count) bytes failed: \(errors)")
            committed += text
            let expected = hex(committed)
            try #require(waitUntil { (try? pane.hexScreen()) == expected })
        }
    }

    @Test func markedTextStaysInTheViewUntilCommitted() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.setMarkedText("ka", selectedRange: NSRange(location: 2, length: 0), replacementRange: none)
        #expect(view.hasMarkedText())
        #expect(view.markedRange() == NSRange(location: 0, length: 2))
        let marked = try view.refresh()
        #expect(marked.preedit == "ka")
        let cursor = try #require(marked.cursor)
        #expect(cellHasInk(try pane.draw(marked), marked, x: cursor.x + 1, y: cursor.y))
        view.insertText("家", replacementRange: none)
        #expect(!view.hasMarkedText())
        #expect(view.markedRange() == none)
        // Only the committed text reached the child: the marked "ka" never did.
        #expect(waitUntil { (try? pane.hexScreen()) == hex("家") })
        #expect(try view.refresh().preedit == nil)
    }

    @Test func unmarkTextDropsTheMarkedText() throws {
        let pane = try readyHexPane("")
        defer { pane.close() }
        let view = PaneView(pane: pane)
        view.setMarkedText(NSAttributedString(string: "n"), selectedRange: NSRange(location: 1, length: 0),
                           replacementRange: none)
        #expect(view.hasMarkedText())
        view.unmarkText()
        #expect(!view.hasMarkedText())
        view.insertText("a", replacementRange: none)
        #expect(waitUntil { (try? pane.hexScreen()) == hex("a") })
    }

    // The candidate window goes under the cursor cell.
    @Test func candidateWindowSitsAtTheCursor() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        pane.writeOutput("abc")
        let view = PaneView(pane: pane)
        _ = try view.refresh()
        let rect = view.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
        let g = pane.geometry
        #expect(rect.origin.x == CGFloat(3 * Int(g.cellWidth)))
        #expect(rect.height == CGFloat(g.cellHeight))
        #expect(rect.width == 0)
    }
}
