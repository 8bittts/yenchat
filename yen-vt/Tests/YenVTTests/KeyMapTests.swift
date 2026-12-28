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

    @Test func extendedMacPhysicalKeys() {
        // The Mac Help/Insert key sends Insert. ISO and JIS keys retain their physical identities.
        let cases: [(UInt16, GhosttyKey)] = [
            (0x69, GHOSTTY_KEY_F13), (0x6B, GHOSTTY_KEY_F14), (0x71, GHOSTTY_KEY_F15),
            (0x6A, GHOSTTY_KEY_F16), (0x40, GHOSTTY_KEY_F17), (0x4F, GHOSTTY_KEY_F18),
            (0x50, GHOSTTY_KEY_F19), (0x5A, GHOSTTY_KEY_F20), (0x47, GHOSTTY_KEY_NUM_LOCK),
            (0x6E, GHOSTTY_KEY_CONTEXT_MENU), (0x72, GHOSTTY_KEY_INSERT),
            (0x0A, GHOSTTY_KEY_INTL_BACKSLASH), (0x5D, GHOSTTY_KEY_INTL_YEN),
            (0x5E, GHOSTTY_KEY_INTL_RO), (0xFFFF, GHOSTTY_KEY_UNIDENTIFIED),
        ]
        for (code, expected) in cases {
            #expect(KeyMap.key(forKeyCode: code) == expected, "Mac code 0x\(String(code, radix: 16))")
        }
    }

    @Test func macFunctionKeysReachTheChildInBothProtocols() throws {
        let codes: [UInt16] = [0x69, 0x6B, 0x71, 0x6A, 0x40, 0x4F, 0x50, 0x5A, 0x47, 0x6E, 0x72]
        let legacy = ["25~", "26~", "28~", "29~", "31~", "32~", "33~", "34~", "", "29~", "2~"]
        let kitty = ["57376u", "57377u", "57378u", "57379u", "57380u", "57381u", "57382u", "57383u",
                     "57360u", "", "2~"]
        for (mode, expected) in [("", legacy), ("\\e[>31u", kitty)] {
            let pane = try readyHexPane(mode)
            defer { pane.close() }
            try #require(codes.count == expected.count)
            let sequences = expected.map { $0.isEmpty ? "" : "\u{1b}[" + $0 }
            for (code, sequence) in zip(codes, sequences) {
                let input = KeyMap.input(try event(code, [], "\u{f704}"))
                let sent = try pane.send(key: input)
                #expect(sent == Array(sequence.utf8), "mode \(mode), code 0x\(String(code, radix: 16))")
            }
            let bytes = sequences.joined()
            #expect(try waitUntil(2) { try pane.hexScreen() == hex(bytes) }, "mode \(mode)")
        }
    }

    @Test func numericPadFlagDoesNotAddNumLockToKittyArrow() throws {
        let pane = try readyHexPane("\\e[>1u")
        defer { pane.close() }
        for flags: NSEvent.ModifierFlags in [[], .numericPad] {
            let input = KeyMap.input(try event(0x7E, flags, "\u{f700}"))
            let sent = try pane.send(key: input)
            #expect(sent == [27, 91, 65], "flags \(flags.rawValue), bytes \(sent)")
        }
        #expect(try waitUntil(2) { try pane.hexScreen() == "1b5b411b5b41" })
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
        // NSEvent+Extension.swift: every modifier but Control and Command counts as used for the text.
        #expect(input.consumedMods == UInt16(GHOSTTY_MODS_SHIFT))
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
