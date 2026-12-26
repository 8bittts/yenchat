import AppKit
import GhosttyVt
import Testing
@testable import YenVT

@MainActor
struct KeyMapTests {
    private func event(_ code: UInt16, _ flags: NSEvent.ModifierFlags, _ text: String,
                       ignoring: String? = nil, type: NSEvent.EventType = .keyDown) throws -> NSEvent {
        try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags, timestamp: 0,
                                      windowNumber: 0, context: nil, characters: text,
                                      charactersIgnoringModifiers: ignoring ?? text, isARepeat: false, keyCode: code))
    }

    private func base(_ code: UInt16) throws -> String {
        let probe = try event(code, [], "")
        return try #require(probe.characters(byApplyingModifiers: []))
    }

    @Test func pressUsesLayoutText() throws {
        let text = try base(0x00)
        let input = KeyMap.input(try event(0x00, [], text))
        #expect(input.text == text)
        #expect(input.unshifted == text.unicodeScalars.first?.value)
        #expect(input.consumedMods == 0)
    }

    // German Shift+7 supplies "/" in both fields. The base key depends on the active layout.
    @Test func shiftedPunctuationKeepsLayoutBase() throws {
        let expected = try base(0x1A)
        let input = KeyMap.input(try event(0x1A, .shift, "/"))
        #expect(input.key == GHOSTTY_KEY_DIGIT_7)
        #expect(input.text == "/")
        #expect(input.consumedMods == UInt16(GHOSTTY_MODS_SHIFT))
        #expect(input.unshifted == expected.unicodeScalars.first?.value)
    }

    @Test func releaseKeepsBaseAndConsumedShiftWithoutText() throws {
        let expected = try base(0x1A)
        let input = KeyMap.input(try event(0x1A, .shift, "/", type: .keyUp))
        #expect(input.action == .release)
        #expect(input.text.isEmpty)
        #expect(input.consumedMods == UInt16(GHOSTTY_MODS_SHIFT))
        #expect(input.unshifted == expected.unicodeScalars.first?.value)
    }

    @Test func controlLeavesTranslationToEncoder() throws {
        let expected = try base(0x00)
        let input = KeyMap.input(try event(0x00, .control, "\u{1}", ignoring: expected))
        #expect(input.text == expected)
        #expect(input.mods == UInt16(GHOSTTY_MODS_CTRL))
        #expect(input.consumedMods == 0)
        #expect(input.unshifted == expected.unicodeScalars.first?.value)
    }

    @Test func optionPreservesTranslatedTextAndPhysicalModifier() throws {
        let expected = try base(0x00)
        let input = KeyMap.input(try event(0x00, .option, "å", ignoring: expected))
        #expect(input.text == "å")
        #expect(input.mods == UInt16(GHOSTTY_MODS_ALT))
        #expect(input.unshifted == expected.unicodeScalars.first?.value)
    }

    @Test func controlQuestionMarkEncodesDelete() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        let active = try KeyMap.table.keys.sorted().first {
            try event($0, [], "").characters(byApplyingModifiers: .shift) == "?"
        }
        if let active {
            let input = KeyMap.input(try event(active, [.control, .shift], "\u{7F}"))
            #expect(try pane.send(key: input) == [0x7F])
        }
        // Replay a second layout's shifted question mark even if the active layout has none.
        for code in [active, 0x1B].compactMap({ $0 }) {
            let input = KeyMap.input(try event(code, [.control, .shift], "\u{7F}", ignoring: "?"))
            #expect(try pane.send(key: input) == [0x7F], "key code \(code)")
        }
    }

    @Test func shiftTabLeavesShiftForTheEncoder() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"))
        defer { pane.close() }
        let input = KeyMap.input(try event(0x30, .shift, "\u{19}"))
        #expect(input.text.isEmpty)
        #expect(input.mods == UInt16(GHOSTTY_MODS_SHIFT))
        #expect(input.consumedMods == 0)
        #expect(try pane.send(key: input) == [0x1B, 0x5B, 0x5A])
    }

    @Test func functionalKeysCarryNoTextOrCodepoint() throws {
        for code in [UInt16(0x24), 0x30, 0x33, 0x35, 0x75, 0x7E, 0x7A] {
            let input = KeyMap.input(try event(code, [], base(code)))
            #expect(input.text.isEmpty, "key code \(code)")
            #expect(input.unshifted == 0, "key code \(code)")
        }
    }
}
