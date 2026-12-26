import GhosttyVt
import Testing
@testable import YenVT

struct BindingSelectionBoundaryTests {
    @Test func heldChordSurvivesConsumptionThroughEveryLookupStage() {
        let chord = UInt16(GHOSTTY_MODS_ALT | GHOSTTY_MODS_SHIFT)
        let flags = chord | UInt16(GHOSTTY_MODS_ALT_SIDE | GHOSTTY_MODS_NUM_LOCK | GHOSTTY_MODS_CAPS_LOCK)
        var event = KeyInput(key: GHOSTTY_KEY_J, action: .repeatPress, mods: flags,
                             consumedMods: chord, text: "Ω", unshifted: 0x66)
        var table: [BindingTrigger: String] = [
            .physical(GHOSTTY_KEY_J, mods: chord): "position",
            .physical(GHOSTTY_KEY_J, mods: 0): "wrong chord",
            .unicode("ω", mods: chord): "translated",
            .unicode("F", mods: chord): "base",
            .unicode("j", mods: chord): "wrong layout",
            .catchAll(mods: chord): "modified",
            .catchAll(mods: 0): "plain"
        ]
        #expect(event.binding(in: table) == "position")
        event.action = .release
        #expect(event.binding(in: table) == nil)
        event.action = .press
        table.removeValue(forKey: .physical(GHOSTTY_KEY_J, mods: chord))
        #expect(event.binding(in: table) == "translated")
        event.text = "x"
        #expect(event.binding(in: table) == "base")
        event.text = "ω\u{301}"
        #expect(event.binding(in: table) == "base")
        event.unshifted = 0
        #expect(event.binding(in: table) == "modified")
        table.removeValue(forKey: .catchAll(mods: chord))
        #expect(event.binding(in: table) == "plain")
    }

    @Test func directInternationalIdentityPrecedesSuppliedLayoutText() {
        let cases: [(UInt16, GhosttyKey)] = [
            (0x0A, GHOSTTY_KEY_INTL_BACKSLASH), (0x5D, GHOSTTY_KEY_INTL_YEN), (0x5E, GHOSTTY_KEY_INTL_RO)
        ]
        for (code, key) in cases {
            let table: [BindingTrigger: String] = [
                .physical(key, mods: 0): "position",
                .unicode("x", mods: 0): "text"
            ]
            let direct = KeyInput(key: KeyMap.key(forKeyCode: code), text: "x")
            let unknown = KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, text: "x")
            #expect(direct.binding(in: table) == "position")
            #expect(unknown.binding(in: table) == "text")
        }
    }

    @Test func onlyEventModifiersLoseLockAndSideBits() {
        let ctrl = UInt16(GHOSTTY_MODS_CTRL)
        let flags = ctrl | UInt16(GHOSTTY_MODS_CAPS_LOCK | GHOSTTY_MODS_CTRL_SIDE)
        var table = [BindingTrigger.unicode("A", mods: flags): "stored"]
        let input = KeyInput(key: GHOSTTY_KEY_A, mods: flags, text: "a")
        #expect(input.binding(in: table) == nil)
        table[.unicode("a", mods: ctrl)] = "plain"
        #expect(input.binding(in: table) == "plain")
        #expect(table[.unicode("a", mods: flags)] == "stored")
    }
}
