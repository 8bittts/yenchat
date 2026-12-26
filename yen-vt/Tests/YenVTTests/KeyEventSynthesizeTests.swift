import AppKit
import GhosttyVt
import Testing
@testable import YenVT

@MainActor
struct KeyEventSynthesizeTests {
    private let shift = UInt16(GHOSTTY_MODS_SHIFT)
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)
    private let alt = UInt16(GHOSTTY_MODS_ALT)
    private let command = UInt16(GHOSTTY_MODS_SUPER)

    private func letter(_ mods: UInt16, translating: UInt16, action: KeyInput.Action = .press) -> KeyInput {
        KeyInput(synthesizing: GHOSTTY_KEY_A, action: action, mods: mods, translationMods: translating) { code, flags in
            guard code == 0 else { return nil }
            switch flags {
            case []: return "α"
            case .shift: return "Α"
            case .option: return "å"
            case .command: return "a"
            default: return "\u{1}"
            }
        }
    }

    @Test func pressHasLayoutText() {
        #expect(letter(0, translating: 0) == KeyInput(key: GHOSTTY_KEY_A, text: "α", unshifted: 0x3b1))
    }

    @Test func shiftAppliesToTextAndIsConsumed() {
        let event = letter(shift, translating: shift)
        #expect(event.text == "Α")
        #expect(event.mods == shift)
        #expect(event.consumedMods == shift)
        #expect(event.unshifted == 0x3b1)
    }

    @Test func controlIsNeverConsumedAndDoesNotAffectText() {
        let event = letter(ctrl, translating: ctrl)
        #expect(event.text == "α")
        #expect(event.mods == ctrl)
        #expect(event.consumedMods == 0)
    }

    @Test func optionFollowsTranslationMods() {
        let translated = letter(alt, translating: alt)
        #expect(translated.text == "å")
        #expect(translated.consumedMods == alt)
        let asAlt = letter(alt, translating: 0)
        #expect(asAlt.mods == alt)
        #expect(asAlt.text == "α")
        #expect(asAlt.consumedMods == 0)
    }

    @Test func releaseHasNoText() {
        let event = letter(shift, translating: shift, action: .release)
        #expect(event.action == .release)
        #expect(event.text.isEmpty)
        #expect(event.unshifted == 0x3b1)
        #expect(event.consumedMods == shift)
    }

    @Test func controlKeyTranslationsProduceNoTextOrCodepoint() {
        let functional: [GhosttyKey] = [
            GHOSTTY_KEY_ENTER, GHOSTTY_KEY_NUMPAD_ENTER, GHOSTTY_KEY_ESCAPE, GHOSTTY_KEY_TAB, GHOSTTY_KEY_BACKSPACE,
            GHOSTTY_KEY_DELETE, GHOSTTY_KEY_INSERT, GHOSTTY_KEY_HOME, GHOSTTY_KEY_END, GHOSTTY_KEY_PAGE_UP, GHOSTTY_KEY_PAGE_DOWN,
            GHOSTTY_KEY_ARROW_UP, GHOSTTY_KEY_ARROW_DOWN, GHOSTTY_KEY_ARROW_LEFT, GHOSTTY_KEY_ARROW_RIGHT,
            GHOSTTY_KEY_CONTEXT_MENU, GHOSTTY_KEY_NUM_LOCK,
            GHOSTTY_KEY_F1, GHOSTTY_KEY_F2, GHOSTTY_KEY_F3, GHOSTTY_KEY_F4, GHOSTTY_KEY_F5,
            GHOSTTY_KEY_F6, GHOSTTY_KEY_F7, GHOSTTY_KEY_F8, GHOSTTY_KEY_F9, GHOSTTY_KEY_F10,
            GHOSTTY_KEY_F11, GHOSTTY_KEY_F12, GHOSTTY_KEY_F13, GHOSTTY_KEY_F14, GHOSTTY_KEY_F15,
            GHOSTTY_KEY_F16, GHOSTTY_KEY_F17, GHOSTTY_KEY_F18, GHOSTTY_KEY_F19, GHOSTTY_KEY_F20,
        ]
        #expect(Set(functional.map(\.rawValue)).count == 37)
        for key in functional {
            for value: Character in ["\r", "\u{f700}", "x"] {
                let event = KeyInput(synthesizing: key, action: .press, mods: 0, translationMods: 0) { _, _ in value }
                #expect(event == KeyInput(key: key))
            }
            let native = KeyInput(synthesizing: key, action: .press, mods: 0, translationMods: 0)
            #expect(native == KeyInput(key: key))
        }
    }

    @Test func commandCanSelectALayoutWithoutBeingConsumed() {
        let event = letter(command | ctrl, translating: command | ctrl, action: .repeatPress)
        #expect(event.action == .repeatPress)
        #expect(event.text == "a")
        #expect(event.unshifted == 0x3b1)
        #expect(event.consumedMods == 0)
    }

    @Test func firstScalarAndFullTranslatedGraphemeAreIndependent() {
        let event = KeyInput(synthesizing: GHOSTTY_KEY_DIGIT_7, action: .press, mods: shift,
                             translationMods: shift) { code, flags in
            guard code == 0x1a else { return nil }
            return flags == .shift ? "e\u{301}" : "𐐀"
        }
        #expect(event.text.unicodeScalars.map(\.value) == [0x65, 0x301])
        #expect(event.unshifted == 0x10400)
    }

    @Test func noTextForControlCharactersOrUnavailableTranslation() {
        for value: Character? in [nil, "\0", "\r", "\u{7f}", "\u{f702}"] {
            let event = KeyInput(synthesizing: GHOSTTY_KEY_A, action: .press, mods: shift,
                                 translationMods: shift) { _, _ in value }
            #expect(event.text.isEmpty)
            #expect(event.unshifted == 0)
            #expect(event.consumedMods == shift)
        }
    }

    @Test func publicEncoderUsesLayoutAndTerminalModes() throws {
        try VTLibrary.bootstrap()
        let core = try TerminalCore(geometry: .init(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                    scrollback: .reference, label: "synthesis")
        let encoder = try InputEncoder(core: core, optionAsAlt: .none)
        #expect(try encoder.encode(letter(shift, translating: shift)) == Array("Α".utf8))
        #expect(try encoder.encode(letter(alt, translating: alt)) == Array("å".utf8))
        encoder.optionAsAlt = .both
        func ascii(_ mods: UInt16, _ translation: UInt16) -> KeyInput {
            KeyInput(synthesizing: GHOSTTY_KEY_A, action: .press, mods: mods,
                     translationMods: translation) { _, flags in flags.isEmpty ? "a" : "å" }
        }
        #expect(try encoder.encode(ascii(alt, 0)) == [0x1b, 0x61])
        #expect(try encoder.encode(ascii(ctrl, ctrl)) == [1])
        let up = KeyInput(synthesizing: GHOSTTY_KEY_ARROW_UP, action: .press, mods: 0, translationMods: 0)
        #expect(try encoder.encode(up) == [27, 91, 65])
        core.write(Array("\u{1b}[?1h".utf8))
        #expect(try encoder.encode(up) == [27, 79, 65])
    }

    @Test func keypadCommaUsesItsOwnLayoutCodeAndUnknownNeverAliasesA() {
        let comma = KeyInput(synthesizing: GHOSTTY_KEY_NUMPAD_COMMA, action: .press,
                             mods: 0, translationMods: 0) { code, _ in code == 0x5f ? "," : "a" }
        #expect(comma.text == ",")
        #expect(comma.unshifted == 44)
        let unknown = KeyInput(synthesizing: GHOSTTY_KEY_UNIDENTIFIED, action: .press,
                               mods: 0, translationMods: 0) { _, _ in "a" }
        #expect(unknown == KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED))
    }

    @Test func combinedModifiersConsumeOnlyShiftAndOption() {
        let modifiers = ctrl | command | shift | alt
        let event = KeyInput(synthesizing: GHOSTTY_KEY_A, action: .press, mods: modifiers,
                             translationMods: modifiers) { _, flags in
            flags == [.shift, .option, .command] ? "ß" : "a"
        }
        #expect(event.mods == modifiers)
        #expect(event.consumedMods == shift | alt)
        #expect(event.text == "ß")
        #expect(event.unshifted == 97)
    }

    @Test func scriptedLayoutPreservesPrivateGlyphsOutsideFunctionKeys() throws {
        try VTLibrary.bootstrap()
        let core = try TerminalCore(geometry: .init(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
                                    scrollback: .reference, label: "scripted-layout")
        let encoder = try InputEncoder(core: core, optionAsAlt: .none)
        for action: KeyInput.Action in [.press, .repeatPress, .release] {
            let event = KeyInput(synthesizing: GHOSTTY_KEY_K, action: action,
                                 mods: shift | alt, translationMods: shift | alt) { code, flags in
                guard code == 0x28 else { return nil }
                return flags == [.shift, .option] ? "\u{f8ff}" : "k"
            }
            #expect(event.unshifted == 107)
            #expect(event.text == (action == .release ? "" : "\u{f8ff}"))
            #expect(try encoder.encode(event) == (action == .release ? [] : [0xef, 0xa3, 0xbf]))
        }
    }

    @Test func scriptedVolumeCodesRemainSeparateFromPhysicalInput() {
        let volume: [(GhosttyKey, UInt16)] = [
            (GHOSTTY_KEY_AUDIO_VOLUME_UP, 0x48), (GHOSTTY_KEY_AUDIO_VOLUME_DOWN, 0x49),
            (GHOSTTY_KEY_AUDIO_VOLUME_MUTE, 0x4a),
        ]
        for (key, expected) in volume {
            let event = KeyInput(synthesizing: key, action: .press,
                                 mods: shift, translationMods: shift) { code, flags in
                code == expected && flags == .shift ? "=" : nil
            }
            #expect(event.text == "=")
            #expect(event.key == key)
            #expect(KeyMap.key(forKeyCode: expected) == GHOSTTY_KEY_UNIDENTIFIED)
        }
    }
}

@MainActor
struct NativeSynthesisLayoutTests {
    @Test func nativeTranslationMatchesHostLayout() throws {
        let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                                                 timestamp: 0, windowNumber: 0, context: nil, characters: "",
                                                 charactersIgnoringModifiers: "", isARepeat: false, keyCode: 0))
        let base = try #require(event.characters(byApplyingModifiers: []))
        let shifted = try #require(event.characters(byApplyingModifiers: .shift))
        let shift = UInt16(GHOSTTY_MODS_SHIFT)
        let option = try #require(event.characters(byApplyingModifiers: .option))
        let alt = UInt16(GHOSTTY_MODS_ALT)
        let ctrl = UInt16(GHOSTTY_MODS_CTRL)
        let cases: [(KeyInput.Action, UInt16, UInt16, String, UInt16)] = [
            (.press, 0, 0, base, 0), (.press, shift, shift, shifted, shift),
            (.press, ctrl, ctrl, base, 0), (.press, alt, alt, option, alt),
            (.press, alt, 0, base, 0), (.release, shift, shift, "", shift)
        ]
        for (action, mods, translation, text, consumed) in cases {
            let input = KeyInput(synthesizing: GHOSTTY_KEY_A, action: action, mods: mods,
                                 translationMods: translation)
            #expect(input.text == text)
            #expect(input.unshifted == base.unicodeScalars.first?.value)
            #expect(input.consumedMods == consumed)
            #expect(input.mods == mods)
        }
    }
}
