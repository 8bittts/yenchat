import GhosttyVt
import Testing
@testable import YenVT

struct UnicodeBindingTests {
    @Test func foldedTextWinsOverUnshiftedWithAltShiftHeld() {
        let held = UInt16(GHOSTTY_MODS_ALT | GHOSTTY_MODS_SHIFT)
        let pairs: [(Unicode.Scalar, String)] = [
            ("g", "G"), ("i", "I"), ("ß", "ẞ"), ("σ", "ς"),
            ("\u{13a0}", "\u{ab70}"), ("\u{432}", "\u{1c80}"),
            ("\u{277}", "\u{a7dd}"), ("ß", "\u{1df95}")
        ]
        for (bound, text) in pairs {
            let table = [
                BindingTrigger.unicode(bound, mods: held): "translated",
                BindingTrigger.unicode("q", mods: held): "base"
            ]
            let event = KeyInput(key: GHOSTTY_KEY_Q, mods: held, consumedMods: held,
                                 text: text, unshifted: 0x71)
            #expect(event.binding(in: table) == "translated", "scalar \(bound.value)")
        }
    }

    @Test func defaultFoldingKeepsDottedDotlessAndMultipleScalarsDistinct() {
        let table = [
            BindingTrigger.unicode("i", mods: 0): "plain",
            BindingTrigger.unicode("ß", mods: 0): "sharp"
        ]
        for text in ["İ", "ı", "i\u{307}", "ss"] {
            let event = KeyInput(key: GHOSTTY_KEY_I, text: text)
            #expect(event.binding(in: table) == nil)
        }
    }

    @Test func keypadIdentityPrecedesUnicode() {
        let table = [
            BindingTrigger.physical(GHOSTTY_KEY_NUMPAD_1, mods: 0): "pad",
            BindingTrigger.unicode("1", mods: 0): "text"
        ]
        let pad = KeyInput(key: GHOSTTY_KEY_NUMPAD_1, mods: UInt16(GHOSTTY_MODS_NUM_LOCK), text: "1")
        let row = KeyInput(key: GHOSTTY_KEY_DIGIT_1, text: "1")
        #expect(pad.binding(in: table) == "pad")
        #expect(row.binding(in: table) == "text")
    }
}
