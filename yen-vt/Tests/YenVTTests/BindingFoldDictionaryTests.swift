import GhosttyVt
import Testing
@testable import YenVT

struct BindingFoldDictionaryTests {
    @Test func equivalentExpansionReplacesAndRemovesOnlyItsOwnChord() {
        let ctrl = UInt16(GHOSTTY_MODS_CTRL)
        var table: [BindingTrigger: String] = [
            .unicode("ß", mods: ctrl): "old",
            .unicode("ß", mods: 0): "plain",
            .unicode("s", mods: ctrl): "single"
        ]
        let previous = table.updateValue("new", forKey: .unicode("\u{1DF95}", mods: ctrl))
        #expect(previous == "old")
        #expect(table.count == 3)
        let event = KeyInput(key: GHOSTTY_KEY_S, mods: ctrl, text: "ẞ")
        #expect(event.binding(in: table) == "new")
        let removed = table.removeValue(forKey: .unicode("ẞ", mods: ctrl))
        #expect(removed == "new")
        #expect(event.binding(in: table) == nil)
        #expect(table[.unicode("ß", mods: 0)] == "plain")
        #expect(table[.unicode("s", mods: ctrl)] == "single")
    }

    @Test func alternatingPairsAndSupplementaryBoundariesStayDistinct() {
        let pairs: [(Unicode.Scalar, Unicode.Scalar)] = [
            ("\u{0100}", "\u{0101}"), ("\u{0102}", "\u{0103}"),
            ("\u{012E}", "\u{012F}"), ("\u{1E900}", "\u{1E922}"),
            ("\u{1E921}", "\u{1E943}"), ("\u{1F88}", "\u{1F80}")
        ]
        var table: [BindingTrigger: Int] = [:]
        for (index, pair) in pairs.enumerated() {
            table[.unicode(pair.0, mods: 0)] = index
        }
        #expect(table.count == pairs.count)
        for (index, pair) in pairs.enumerated() {
            #expect(table[.unicode(pair.1, mods: 0)] == index)
        }
        #expect(table[.unicode("\u{1E923}", mods: 0)] == nil)
        #expect(table[.unicode("\u{1F00}", mods: 0)] == nil)
    }
}
