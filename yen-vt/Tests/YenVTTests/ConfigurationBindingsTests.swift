import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationBindingsTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")
    private let forward = KeyInput(key: GHOSTTY_KEY_ARROW_RIGHT, mods: UInt16(GHOSTTY_MODS_ALT))

    private func actions(_ entry: BindingTable.Entry?) -> [String]? {
        guard case .leaf(let leaf) = entry else { return nil }
        return leaf.actions.map { String(decoding: $0.raw, as: UTF8.self) }
    }

    @Test func configBindingsStartWithMacDefaultsIncludingTheLastChainParent() {
        let input = ConfigurationFile("keybind = chain=new_tab", source: "startup")
        let bindings = ConfigurationBindings(input)
        #expect(bindings.diagnostics.isEmpty)
        #expect(bindings.root.entries.count == 95)
        #expect(actions(bindings.binding(for: forward)) == ["esc:f", "new_tab"])
        let command = UInt16(GHOSTTY_MODS_SUPER)
        let physical = KeyInput(key: GHOSTTY_KEY_DIGIT_1, mods: command, text: "&")
        let translated = KeyInput(key: GHOSTTY_KEY_A, mods: command, text: "1")
        #expect(actions(bindings.binding(for: physical)) == ["goto_tab:1"])
        #expect(actions(bindings.binding(for: translated)) == ["goto_tab:1"])
        let copy = KeyInput(key: GHOSTTY_KEY_C, mods: command, text: "C")
        guard case .leaf(let leaf) = bindings.binding(for: copy) else {
            Issue.record("Expected the default copy shortcut")
            return
        }
        #expect(leaf.flags == [.performable])
        #expect(leaf.actions.first?.raw == Array("copy_to_clipboard:mixed".utf8))
    }

    @Test func configBindingsSeparateBareClearAndEmptyAssignmentsAcrossSources() {
        let input = ConfigurationFile("keybind=clear\nkeybind\nkeybind=chain=reset", source: "base")
        var bindings = ConfigurationBindings(input)
        #expect(bindings.root.entries.isEmpty)
        #expect(bindings.diagnostics.map(\.issue) == [.valueRequired, .invalidFormat])
        bindings.apply(ConfigurationFile("keybind=a=ignore\nkeybind=nav/b=reset", source: "local"))
        #expect(actions(bindings.binding(for: a)) == ["ignore"])
        #expect(actions(bindings.binding(for: b, in: "nav")) == ["reset"])
        for token in ["\"\"", " \t"] {
            bindings.apply(ConfigurationFile("keybind = \(token)\nkeybind=chain=ignore", source: "reset"))
            #expect(bindings.root.entries.count == 95)
            #expect(bindings.table(named: "nav") == nil)
            #expect(bindings.binding(for: a) == nil)
            #expect(actions(bindings.binding(for: forward)) == ["esc:f", "ignore"])
            bindings.apply(ConfigurationFile("keybind=nav/a=new_tab\nkeybind=clear", source: "clear"))
            #expect(bindings.root.entries.isEmpty)
            #expect(bindings.table(named: "nav") == nil)
        }
        #expect(bindings.diagnostics.map(\.origin) == [.init(source: "base", line: 2), .init(source: "base", line: 3)])
    }

    @Test func configBindingsDistinguishTableSeparatorsFromSlashKeysAndQuotedPayloads() {
        let text = "\u{feff}keybind = clear\r\n# comment\r\nkeybind = /=ignore\r\n"
            + "keybind = ctrl+/=reset\r\nkeybind = a>/=new_tab\r\n"
            + "keybind = \"nav//=text:/a=+>b:c  \"\r\nkeybind = nav/ctrl+==text:/=\r\n"
            + "keybind = b=text:nav/a=reset"
        let bindings = ConfigurationBindings(ConfigurationFile(text, source: "keys"))
        let slash = KeyInput(key: GHOSTTY_KEY_SLASH, text: "/")
        let chord = KeyInput(key: GHOSTTY_KEY_SLASH, mods: UInt16(GHOSTTY_MODS_CTRL), text: "/")
        let equals = KeyInput(key: GHOSTTY_KEY_EQUAL, mods: UInt16(GHOSTTY_MODS_CTRL), text: "=")
        #expect(bindings.diagnostics.isEmpty)
        #expect(actions(bindings.binding(for: slash)) == ["ignore"])
        #expect(actions(bindings.binding(for: chord)) == ["reset"])
        #expect(actions(bindings.binding(for: slash, in: "nav")) == ["text:/a=+>b:c  "])
        #expect(actions(bindings.binding(for: equals, in: "nav")) == ["text:/="])
        #expect(actions(bindings.binding(for: b)) == ["text:nav/a=reset"])
        guard case .leader(let children) = bindings.binding(for: a) else {
            Issue.record("The slash must stay in the sequence")
            return
        }
        #expect(actions(slash.binding(in: children)) == ["new_tab"])
    }

    @Test func configBindingsKeepLastSuccessfulTableAcrossErrorsAndSourceChanges() {
        let first = ConfigurationFile("""
        keybind=clear
        keybind=a=ignore
        keybind=nav/unconsumed:control+ẞ>b=goto_tab:009
        keybind=other/chain=no_such_action
        keybind=b=goto_tab:-1
        """, source: "first")
        let second = ConfigurationFile("""
        # ignored
        font-feature=+liga
        keybind
        keybind=bad/a=no_such_action
        keybind=nav/ctrl+control+c=ignore
        keybind=chain=unbind
        keybind=chain=new_split:down
        """, source: "second")
        var bindings = ConfigurationBindings(first)
        bindings.apply(second)
        #expect(bindings.diagnostics.map(\.issue) == [
            .invalidFormat, .invalidFormat, .valueRequired, .invalidAction, .invalidFormat, .invalidFormat
        ])
        #expect(bindings.diagnostics.map(\.origin.line) == [4, 5, 3, 4, 5, 6])
        #expect(bindings.diagnostics.map(\.origin.source) == ["first", "first", "second", "second", "second", "second"])
        #expect(bindings.table(named: "other")?.entries.isEmpty == true)
        #expect(bindings.table(named: "bad")?.entries.isEmpty == true)
        #expect(actions(bindings.binding(for: a)) == ["ignore"])
        let prefix = KeyInput(key: GHOSTTY_KEY_S, mods: UInt16(GHOSTTY_MODS_CTRL), text: "ß")
        guard case .leader(let children) = bindings.binding(for: prefix, in: "nav"),
              case .leaf(let leaf) = b.binding(in: children) else {
            Issue.record("A rejected edit lost the named sequence")
            return
        }
        #expect(leaf.flags == [.unconsumed])
        #expect(leaf.triggers.map(\.spelling) == ["control+ẞ", "b"])
        #expect(leaf.actions.map(\.raw) == [Array("goto_tab:009".utf8), Array("new_split:down".utf8)])
    }

    @Test func configBindingsTableClearRetainsTheRootParentAndOtherTables() {
        let file = ConfigurationFile("""
        keybind=clear
        keybind=a=new_tab
        keybind=one/b=reset
        keybind=two/a=ignore
        keybind=one/
        \(Fixture.chainedBinding("close_surface"))
        keybind=two/clear
        keybind=chain=reset
        """, source: "named")
        let bindings = ConfigurationBindings(file)
        #expect(bindings.table(named: "one")?.entries.isEmpty == true)
        #expect(actions(bindings.binding(for: a, in: "two")) == ["ignore"])
        #expect(actions(bindings.binding(for: a)) == ["new_tab", "close_surface", "reset"])
        #expect(bindings.diagnostics == [.init(origin: .init(source: "named", line: 7), issue: .invalidFormat)])
    }

    @Test func configBindingsSuccessfulUnbindPreventsChainFallbackToAnotherTable() {
        let file = ConfigurationFile("""
        keybind=clear
        keybind=a=new_tab
        keybind=nav/b=reset
        keybind=nav/a=unbind
        keybind=chain=ignore
        keybind=nav/b=unbind
        keybind=chain=new_window
        keybind=nav/
        keybind=chain=reset
        """, source: "unbind")
        let bindings = ConfigurationBindings(file)
        #expect(bindings.diagnostics.map(\.origin.line) == [5, 7])
        #expect(bindings.diagnostics.map(\.issue) == [.invalidFormat, .invalidFormat])
        #expect(bindings.table(named: "nav")?.entries.isEmpty == true)
        #expect(actions(bindings.binding(for: a)) == ["new_tab", "reset"])
    }

    @Test func configBindingsSelectOneTableByOriginalUTF8WithoutActivationOrFallback() {
        let file = ConfigurationFile("""
        keybind=clear
        keybind=a=activate_key_table:é
        keybind=é/b=ignore
        keybind=e\u{301}/b=reset
        keybind=Nav/catch_all=new_tab
        keybind=nav/b=new_window
        keybind=work mode/global:ctrl+a=quit
        """, source: "names")
        let bindings = ConfigurationBindings(file)
        #expect(bindings.diagnostics.isEmpty)
        #expect(actions(bindings.binding(for: a)) == ["activate_key_table:é"])
        #expect(bindings.binding(for: a, in: "é") == nil)
        #expect(actions(bindings.binding(for: b, in: "é")) == ["ignore"])
        #expect(actions(bindings.binding(for: b, in: "e\u{301}")) == ["reset"])
        #expect(actions(bindings.binding(for: b, in: "Nav")) == ["new_tab"])
        #expect(actions(bindings.binding(for: b, in: "nav")) == ["new_window"])
        #expect(bindings.binding(for: a, in: "missing") == nil)
        let ctrlA = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_CTRL), text: "a")
        #expect(actions(bindings.binding(for: ctrlA, in: "work mode")) == ["quit"])
        let release = KeyInput(key: GHOSTTY_KEY_A, action: .release, text: "a")
        #expect(bindings.binding(for: release, in: "Nav") == nil)
    }
}

extension Fixture {
    static func chainedBinding(_ action: String) -> String {
        "keybind=chain=\(action)"
    }
}
