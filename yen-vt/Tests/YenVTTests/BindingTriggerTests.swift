import GhosttyVt
import Testing
@testable import YenVT

struct BindingTriggerTests {
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)

    @Test func quotePositionAndQuoteTextAreDistinct() {
        let position = BindingTrigger.physical(GHOSTTY_KEY_QUOTE, mods: ctrl)
        let character = BindingTrigger.unicode("'", mods: ctrl)
        let bindings = [position: "new_window", character: "new_tab"]
        let quote = KeyInput(key: GHOSTTY_KEY_QUOTE, mods: ctrl, text: "'")
        let other = KeyInput(key: GHOSTTY_KEY_A, mods: ctrl, text: "'")
        #expect(quote.binding(in: bindings) == "new_window")
        #expect(other.binding(in: bindings) == "new_tab")
        #expect(other.binding(in: [position: "new_window"]) == nil)
    }

    @Test func foldedBaseMatchesAcrossPositionsWithoutInventingText() {
        let bindings = [BindingTrigger.unicode("A", mods: ctrl): "new_window"]
        var event = KeyInput(key: GHOSTTY_KEY_J, mods: ctrl, unshifted: 0x61)
        #expect(event.binding(in: bindings) == "new_window")
        event.unshifted = 0
        #expect(event.binding(in: bindings) == nil)
    }

    @MainActor
    @Test func translatedScalarWinsBeforeBaseEvenWithConsumedShift() {
        let chord = UInt16(GHOSTTY_MODS_SUPER | GHOSTTY_MODS_SHIFT)
        let mods = chord | UInt16(GHOSTTY_MODS_SHIFT_SIDE | GHOSTTY_MODS_CAPS_LOCK | GHOSTTY_MODS_NUM_LOCK)
        let event = KeyInput(synthesizing: GHOSTTY_KEY_J, action: .repeatPress,
                             mods: mods, translationMods: chord) { _, flags in
            flags.isEmpty ? "f" : "G"
        }
        let bindings = [
            BindingTrigger.unicode("g", mods: chord): "previous",
            BindingTrigger.unicode("f", mods: chord): "end",
            BindingTrigger.unicode("g", mods: UInt16(GHOSTTY_MODS_SUPER)): "next"
        ]
        #expect(event.binding(in: bindings) == "previous")
    }

    @Test func oneScalarBeforeFoldingThenBaseThenCatchAll() {
        let bindings = [
            BindingTrigger.unicode("ẞ", mods: ctrl): "sharp",
            BindingTrigger.unicode("é", mods: ctrl): "accent",
            BindingTrigger.unicode("e", mods: ctrl): "first",
            BindingTrigger.unicode("q", mods: ctrl): "base",
            BindingTrigger.catchAll(mods: ctrl): "modified",
            BindingTrigger.catchAll(mods: 0): "plain"
        ]
        var event = KeyInput(key: GHOSTTY_KEY_Q, mods: ctrl, text: "ß", unshifted: 0x71)
        #expect(event.binding(in: bindings) == "sharp")
        event.text = "e\u{301}"
        #expect(event.binding(in: bindings) == "base")
        event.text = "ss"
        event.unshifted = 0
        #expect(event.binding(in: bindings) == "modified")
        event.mods = UInt16(GHOSTTY_MODS_ALT)
        #expect(event.binding(in: bindings) == "plain")
        event.action = .release
        #expect(event.binding(in: bindings) == nil)
    }
}
