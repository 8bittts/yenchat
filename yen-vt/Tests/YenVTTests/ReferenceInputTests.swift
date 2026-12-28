// Keys, committed text, paste and focus as the reference surface handles them, at the pane interface.
// Expected values come from the pinned engine: Surface.zig (keyCallback, preeditCallback,
// completeClipboardPaste, focusCallback) and input/key_encode.zig.
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

private let esc = "\u{1b}"
private let shift = UInt16(GHOSTTY_MODS_SHIFT)
private let alt = UInt16(GHOSTTY_MODS_ALT)
private let up = KeyInput(key: GHOSTTY_KEY_ARROW_UP)
private let x = KeyInput(key: GHOSTTY_KEY_X, text: "x", unshifted: 0x78)

/// Text an input method committed; no key belongs to it.
private func committed(_ text: String) -> KeyInput { KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, text: text) }

@Suite("Keys and text the reference surface handles")
struct ReferenceInputTests {
    /// Everything the child received before a final "!".
    private func check(_ pane: Pane, _ expected: String, _ place: SourceLocation = #_sourceLocation) throws {
        try pane.type("!", enter: false)
        try #require(waitUntil { (try? pane.hexScreen().hasSuffix("21")) == true })
        let received = String(try pane.hexScreen().dropLast(2))
        #expect(received == hex(expected), sourceLocation: place)
    }

    private func sent(_ keys: [KeyInput], modes: String = "", optionAsAlt: OptionAsAlt = .none) throws -> String {
        let pane = try readyHexPane(modes)
        defer { pane.close(grace: 0) }
        pane.optionAsAlt = optionAsAlt
        return String(decoding: try keys.flatMap { try pane.send(key: $0) }, as: UTF8.self)
    }

    /// A pane whose terminal does not echo the input: an echo would move the text under test.
    private func quiet(_ text: String) throws -> Pane {
        let pane = try Fixture.pane(Fixture.command("stty -echo; printf READY; exec sleep 10"), cols: 40, rows: 6)
        try #require(waitUntil { try pane.capture().text[0] == "READY" })
        pane.writeOutput("\(esc)[H\(esc)[2J\(esc)[3J" + text)
        return pane
    }

    private func selected() throws -> Pane {
        let pane = try quiet("alpha bravo")
        try pane.core.setSelection(GhosttySelection(start: pane.core.gridRef(x: 0, y: 0),
                                                    end: pane.core.gridRef(x: 4, y: 0), rectangle: false))
        try #require(try pane.selectionText() == "alpha")
        return pane
    }

    private func scrolledUp() throws -> Pane {
        let pane = try quiet((0..<40).map { "row \($0)" }.joined(separator: "\r\n"))
        try pane.scrollToTop()
        try #require(try pane.capture().text[0] == "row 0")
        return pane
    }

    // MARK: text without a key
    @Test func committedTextIsSentWithoutAKey() throws {
        #expect(try sent([committed("か")]) == "か")
        #expect(try sent([committed("か")], modes: "\\e[>8u") == "か")
        #expect(try sent([committed("😀")], modes: "\\e[>8u") == "😀")
    }

    @Test func anArrowAfterCommittedTextStillMovesTheCursor() throws {
        #expect(try sent([committed("하"), KeyInput(key: GHOSTTY_KEY_ARROW_RIGHT)]) == "하\(esc)[C")
    }

    @Test func aComposingKeySendsNothing() throws {
        let key = KeyInput(key: GHOSTTY_KEY_ARROW_LEFT, action: .repeatPress, composing: true)
        #expect(try sent([key]).isEmpty)
    }

    // MARK: modifiers
    @Test func optionAsAltSendsTheTranslatedTextWithAnEscape() throws {
        let key = KeyInput(key: GHOSTTY_KEY_F, mods: alt | shift, consumedMods: shift, text: "F", unshifted: 0x66)
        #expect(try sent([key], optionAsAlt: .both) == "\(esc)F")
    }

    @Test func optionAsAltReportsTheUntranslatedCodepointInModifyOtherKeys() throws {
        let key = KeyInput(key: GHOSTTY_KEY_F, mods: alt, text: "f", unshifted: 0x66)
        #expect(try sent([key], modes: "\\e[>4;2m", optionAsAlt: .both) == "\(esc)[27;3;102~")
    }

    @Test func optionTextIsPlainTextInTheKittyProtocol() throws {
        let key = KeyInput(key: GHOSTTY_KEY_A, mods: alt, consumedMods: alt, text: "å", unshifted: 0x61)
        #expect(try sent([key], modes: "\\e[>1u") == "å")
    }

    @Test func modifierKeysReachAProgramThatReportsAllKeys() throws {
        let down = KeyInput(key: GHOSTTY_KEY_SHIFT_LEFT, mods: shift)
        let release = KeyInput(key: GHOSTTY_KEY_SHIFT_LEFT, action: .release)
        #expect(try sent([down, release], modes: "\\e[>10u") == "\(esc)[57441;2u\(esc)[57441;1:3u")
    }

    // input/keycodes.zig names code 0x5F, which a Japanese or Brazilian keyboard has.
    @Test func keypadCommaHasAName() {
        #expect(KeyMap.key(forKeyCode: 0x5F) == GHOSTTY_KEY_NUMPAD_COMMA)
    }

    // MARK: focus
    @Test func losingFocusReleasesTheHeldKey() throws {
        let pane = try readyHexPane("\\e[>3u\\e[?1004h")
        defer { pane.close(grace: 0) }
        try pane.send(key: up)
        try pane.focus(false)
        try check(pane, "\(esc)[1;1:1A\(esc)[1;1:3A\(esc)[O")
    }

    @Test func losingFocusReleasesOnlyTheKeyStillDown() throws {
        let pane = try readyHexPane("\\e[>3u\\e[?1004h")
        defer { pane.close(grace: 0) }
        try pane.send(key: up)
        try pane.send(key: KeyInput(key: GHOSTTY_KEY_ARROW_DOWN))
        try pane.send(key: KeyInput(key: GHOSTTY_KEY_ARROW_UP, action: .release))
        try pane.focus(false)
        try check(pane, "\(esc)[1;1:1A\(esc)[1;1:1B\(esc)[1;1:3A\(esc)[1;1:3B\(esc)[O")
    }

    @Test func losingFocusReleasesEveryHeldKeyOnce() throws {
        let pane = try readyHexPane("\\e[>3u\\e[?1004h")
        defer { pane.close(grace: 0) }
        try pane.send(key: up)
        try pane.send(key: KeyInput(key: GHOSTTY_KEY_ARROW_DOWN))
        try pane.focus(false)
        try check(pane, "\(esc)[1;1:1A\(esc)[1;1:1B\(esc)[1;1:3A\(esc)[1;1:3B\(esc)[O")
    }

    @Test func losingFocusReleasesBothSidesOfAHeldModifier() throws {
        let pane = try readyHexPane("\\e[>10u")
        defer { pane.close(grace: 0) }
        var key = up
        key.mods = shift
        try pane.send(key: key)
        try pane.focus(false)
        pane.writeOutput("\(esc)[<u")
        try check(pane, "\(esc)[1;2:1A\(esc)[1;2:3A\(esc)[57447;1:3u\(esc)[57441;1:3u")
    }

    @Test func losingFocusAfterTheReleaseSendsNothing() throws {
        let pane = try readyHexPane("\\e[>3u")
        defer { pane.close(grace: 0) }
        try pane.send(key: up)
        var release = up
        release.action = .release
        try pane.send(key: release)
        try pane.focus(false)
        try check(pane, "\(esc)[1;1:1A\(esc)[1;1:3A")
    }

    // MARK: typing changes the view
    @Test func typingClearsTheSelection() throws {
        let pane = try selected()
        defer { pane.close(grace: 0) }
        try pane.send(key: x)
        let text = try pane.selectionText()
        #expect(text == nil)
    }

    @Test func aModifierKeyKeepsTheSelection() throws {
        let pane = try selected()
        defer { pane.close(grace: 0) }
        pane.writeOutput("\(esc)[>10u")
        let bytes = try pane.send(key: KeyInput(key: GHOSTTY_KEY_SHIFT_LEFT, mods: shift))
        #expect(!bytes.isEmpty)
        let text = try pane.selectionText()
        #expect(text == "alpha")
    }

    @Test func aKeyThatSendsNothingKeepsTheSelection() throws {
        let pane = try selected()
        defer { pane.close(grace: 0) }
        var release = x
        release.action = .release
        try pane.send(key: release)
        let text = try pane.selectionText()
        #expect(text == "alpha")
    }

    @Test func typingScrollsToTheBottom() throws {
        let pane = try scrolledUp()
        defer { pane.close(grace: 0) }
        try pane.send(key: x)
        #expect(try pane.capture().text.last == "row 39")
    }

    @Test func composingClearsTheSelection() throws {
        let pane = try selected()
        defer { pane.close(grace: 0) }
        try pane.setMarkedText("か")
        let text = try pane.selectionText()
        #expect(text == nil)
    }

    // MARK: paste
    @Test func pasteScrollsToTheBottom() throws {
        let pane = try scrolledUp()
        defer { pane.close(grace: 0) }
        #expect(try pane.paste("x") == .pasted)
        #expect(try pane.capture().text.last == "row 39")
    }

    @Test func aPasteThatNeedsConfirmationStaysInHistory() throws {
        let pane = try scrolledUp()
        defer { pane.close(grace: 0) }
        #expect(try pane.paste("ls\n") == .needsConfirmation)
        #expect(try pane.capture().text[0] == "row 0")
    }

    @Test func emptyPasteDoesNothing() throws {
        let pane = try scrolledUp()
        defer { pane.close(grace: 0) }
        #expect(try pane.paste("") == .pasted)
        #expect(try pane.capture().text[0] == "row 0")
    }
}
