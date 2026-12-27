import Darwin
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationKeyRemapTests {
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)
    private let rightCtrl = UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_CTRL_SIDE)
    private let alt = UInt16(GHOSTTY_MODS_ALT)
    private let rightAlt = UInt16(GHOSTTY_MODS_ALT | GHOSTTY_MODS_ALT_SIDE)
    private let command = UInt16(GHOSTTY_MODS_SUPER)

    private func actions(_ entry: BindingTable.Entry?) -> [String]? {
        guard case .leaf(let leaf) = entry else { return nil }
        return leaf.actions.map(\.name)
    }

    @Test func configurationRemapsRootAndNamedLookupsWithoutBreakingChainsAcrossFiles() {
        var bindings = ConfigurationBindings(ConfigurationFile("""
        keybind=clear
        keybind=super+t=ignore
        key-remap=control=command
        keybind=chain=reset
        keybind=nav/super+a=new_tab
        """, source: "first"))
        let saved = bindings
        bindings.apply(ConfigurationFile("""
        key-remap=ctrl=bad
        keybind=chain=new_window
        key-remap=option=control
        \(Fixture.chainedBinding("close_surface"))
        """, source: "next"))
        let t = KeyInput(key: GHOSTTY_KEY_T, mods: ctrl, text: "t")
        let a = KeyInput(key: GHOSTTY_KEY_A, mods: rightCtrl, text: "a")
        #expect(actions(bindings.binding(for: t)) == ["ignore", "reset"])
        #expect(actions(bindings.binding(for: a, in: "nav")) == ["new_tab", "new_window", "close_surface"])
        #expect(bindings.binding(for: a) == nil)
        #expect(bindings.binding(for: t, in: "nav") == nil)
        #expect(bindings.binding(for: KeyInput(key: GHOSTTY_KEY_T, mods: alt, text: "t")) == nil)
        #expect(bindings.diagnostics.map(\.origin) == [.init(source: "next", line: 1)])
        #expect(actions(saved.binding(for: a, in: "nav")) == ["new_tab"])
        #expect(saved.diagnostics.isEmpty)
    }

    @Test func configurationRemapResetsAreIndependentOfBindingDefaultsAndLastParents() {
        let t = KeyInput(key: GHOSTTY_KEY_T, mods: rightCtrl, text: "t")
        let mapped = ConfigurationBindings(ConfigurationFile("key-remap=ctrl=cmd", source: "base"))
        for value in ["key-remap", "key-remap =", "key-remap=\"\""] {
            var copy = mapped
            copy.apply(ConfigurationFile("keybind=clear\nkeybind=\nkeybind=chain=new_tab", source: "defaults"))
            #expect(actions(copy.binding(for: t)) == ["new_tab"])
            copy.apply(ConfigurationFile(value + "\nkeybind=chain=reset", source: "clear"))
            #expect(copy.binding(for: t) == nil)
            let forward = KeyInput(key: GHOSTTY_KEY_ARROW_RIGHT, mods: alt)
            #expect(actions(copy.binding(for: forward)) == ["esc", "new_tab", "reset"])
            #expect(copy.diagnostics.isEmpty)
            #expect(actions(mapped.binding(for: t)) == ["new_tab"])
        }
    }

    @Test func configurationRemapReloadReopensIncludedRulesWithoutRetainingEdits() throws {
        let scratch = try #require(getenv("YEN_VT_SCRATCH"))
        let path = try #require(String(validatingCString: scratch))
        try #require(path.hasPrefix("/") && path != "/")
        let home = URL(filePath: path, directoryHint: .isDirectory).resolvingSymlinksInPath()
            .appending(path: "remaps-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer {
            do { try FileManager.default.removeItem(at: home) }
            catch { Issue.record("Cannot remove the remap fixture") }
        }
        let xdg = home.appending(path: "xdg", directoryHint: .isDirectory)
        let dir = xdg.appending(path: "yen", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let root = dir.appending(path: "config.yen")
        let child = dir.appending(path: "mods")
        try Data("keybind=nav/super+a=reset\nconfig-file=mods\n".utf8).write(to: root, options: .atomic)
        let roots = ConfigurationRoots(environment: ["XDG_CONFIG_HOME": xdg.path], homeDirectory: home.path,
            applicationSupportDirectory: home.appending(path: "Library/Application Support").path,
            bundleIdentifier: "com.yenchat.yen")
        func reload(_ text: String) throws -> ConfigurationBindings {
            try Data(text.utf8).write(to: child, options: .atomic)
            let load = roots.read()
            #expect(load.diagnostics.isEmpty)
            #expect(load.file.errors.isEmpty)
            return ConfigurationBindings(load.file)
        }
        let t = KeyInput(key: GHOSTTY_KEY_T, mods: ctrl, text: "t")
        let a = KeyInput(key: GHOSTTY_KEY_A, mods: rightCtrl, text: "a")
        let original = try reload("# no mappings")
        #expect(original.binding(for: t) == nil)
        #expect(original.binding(for: a, in: "nav") == nil)
        let edited = try reload("key-remap=ctrl=super\nkey-remap=broken")
        #expect(actions(edited.binding(for: t)) == ["new_tab"])
        #expect(actions(edited.binding(for: a, in: "nav")) == ["reset"])
        #expect(edited.diagnostics.map(\.origin) == [.init(source: child.path, line: 2)])
        let restored = try reload("# removed")
        #expect(restored.diagnostics.isEmpty)
        #expect(restored.binding(for: t) == nil)
        #expect(restored.binding(for: a, in: "nav") == nil)
        #expect(actions(edited.binding(for: t)) == ["new_tab"])
        #expect(edited.root.entries.count == 95)
    }

    @Test func configurationRemapUpdatesSidedSlotsWithoutChangingSimultaneousPriority() {
        var bindings = ConfigurationBindings(ConfigurationFile("""
        key-remap=ctrl=super
        key-remap=alt=ctrl
        key-remap=control=cmd
        """, source: "ordered"))
        func mapped(_ mods: UInt16) -> UInt16 {
            bindings.bindingInput(for: KeyInput(key: GHOSTTY_KEY_T, mods: mods)).mods
        }
        #expect(mapped(ctrl | alt) == command | alt)
        #expect(mapped(rightCtrl | alt) == command | alt)
        #expect(mapped(ctrl | rightAlt) == ctrl)
        #expect(mapped(rightCtrl | rightAlt) == rightCtrl)
        #expect(mapped(alt) == ctrl)
        #expect(mapped(command) == command)
        bindings.apply(ConfigurationFile("""
        key-remap=left_control=right_option
        key-remap=right_opt=left_command
        """, source: "overrides"))
        #expect(mapped(ctrl) == rightAlt)
        #expect(mapped(rightCtrl) == command)
        #expect(mapped(rightAlt) == command)
        #expect(mapped(ctrl | alt) == rightAlt)
        #expect(mapped(rightCtrl | rightAlt) == rightCtrl | command)
        bindings.apply(ConfigurationFile("key-remap=_ctrl=_super", source: "both"))
        #expect(mapped(ctrl) == command)
        #expect(mapped(rightCtrl) == command)
        bindings.apply(ConfigurationFile("key-remap=right_ctrl=left_ctrl\nkey-remap=shift=right_shift", source: "sides"))
        #expect(mapped(rightCtrl) == ctrl)
        #expect(mapped(UInt16(GHOSTTY_MODS_SHIFT)) == UInt16(GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_SHIFT_SIDE))
        #expect(bindings.diagnostics.isEmpty)
    }

    @Test func configurationRemapKeepsLayoutBytesAndConsumedModifiersThroughBindingSelection() {
        let bindings = ConfigurationBindings(ConfigurationFile("""
        keybind=clear
        key-remap=option=right_ctrl
        keybind=ctrl+key_a=ignore
        keybind=ctrl+å=reset
        keybind=ctrl+a=new_tab
        keybind=ctrl+catch_all=new_window
        keybind=catch_all=close_window
        """, source: "layout"))
        let locks = UInt16(GHOSTTY_MODS_CAPS_LOCK | GHOSTTY_MODS_NUM_LOCK)
        let raw = KeyInput(key: GHOSTTY_KEY_A, action: .repeatPress, mods: rightAlt | locks,
                           consumedMods: rightAlt, text: "å", unshifted: 97, composing: true)
        var expected = raw
        expected.mods = rightCtrl | locks
        #expect(bindings.bindingInput(for: raw) == expected)
        #expect(actions(bindings.binding(for: raw)) == ["ignore"])
        #expect(raw.mods == rightAlt | locks)
        #expect(actions(raw.binding(in: bindings.root.entries)) == ["close_window"])
        var event = raw
        event.key = GHOSTTY_KEY_B
        #expect(actions(bindings.binding(for: event)) == ["reset"])
        event.text = "a\u{030a}"
        #expect(Array(bindings.bindingInput(for: event).text.utf8) == [0x61, 0xcc, 0x8a])
        #expect(actions(bindings.binding(for: event)) == ["new_tab"])
        event.unshifted = 0
        #expect(actions(bindings.binding(for: event)) == ["new_window"])
        event.action = .release
        #expect(bindings.bindingInput(for: event).mods == rightCtrl | locks)
        #expect(bindings.binding(for: event) == nil)
        #expect(bindings.diagnostics.isEmpty)
    }

    @Test func configurationRemapAppliesOnceToEachSequenceInputInEitherTable() {
        let bindings = ConfigurationBindings(ConfigurationFile("""
        keybind=clear
        key-remap=ctrl=super
        key-remap=super=alt
        keybind=super+t>super+a=ignore
        keybind=nav/super+t>super+a=new_tab
        """, source: "sequence"))
        let t = KeyInput(key: GHOSTTY_KEY_T, mods: ctrl, text: "t")
        let a = KeyInput(key: GHOSTTY_KEY_A, mods: rightCtrl, text: "a")
        for name: String? in [nil, "nav"] {
            guard case .leader(let children) = bindings.binding(for: t, in: name) else {
                Issue.record("Expected the remapped sequence prefix")
                continue
            }
            #expect(actions(bindings.binding(for: a, in: children)) == [name == nil ? "ignore" : "new_tab"])
            #expect(a.binding(in: children) == nil)
        }
    }

    @Test func configurationRemapRejectsMalformedValuesInLineOrderAndPreservesTheLastRule() {
        var data = Array("\u{feff}# settings\r\nkey-remap=ctrl=super\r\nkey-remap=ctrl =alt\n".utf8)
        data += Array("keybind=global:/=ignore\nkey-remap=super=CTRL\nkey-remap=ctrl=".utf8)
        data += [0xff] + Array("\nkey-remap=".utf8) + [0xff] + Array("=ctrl\nkeybind=a=no_such_action\n".utf8)
        let invalid = ["clear", "ctrl=alt=cmd", "cmd=alt\0", "left_caps_lock=ctrl", "ctrl=right_num_lock",
                       "ctrl+alt=super", "ctrl", "left_control=right__ctrl", "ctrl=opt # note"]
        for value in invalid { data += Array("key-remap=\(value)\n".utf8) }
        let file = ConfigurationFile(bytes: data, source: "bytes")
        let bindings = ConfigurationBindings(file)
        let expected: [ConfigurationBindings.Diagnostic.Issue] = [
            .invalidRemap(Array("ctrl =alt".utf8)), .invalidFormat, .invalidRemap(Array("super=CTRL".utf8)),
            .invalidRemap(Array("ctrl=".utf8) + [0xff]), .invalidRemap([0xff] + Array("=ctrl".utf8)), .invalidAction
        ]
        #expect(file.errors.isEmpty)
        #expect(bindings.diagnostics.map(\.origin) == (3...17).map { .init(source: "bytes", line: $0) })
        #expect(bindings.diagnostics.map(\.issue) == expected + invalid.map { .invalidRemap(Array($0.utf8)) })
        let t = KeyInput(key: GHOSTTY_KEY_T, mods: ctrl, text: "t")
        #expect(actions(bindings.binding(for: t)) == ["new_tab"])
    }

    @Test func configurationRemapsOriginalActivationBytesOnceForDistinctNamedInputs() throws {
        let targets: [(GhosttyKey, String, [UInt8])] = [
            (GHOSTTY_KEY_A, "a", [0xff]), (GHOSTTY_KEY_B, "b", [0xfe]),
            (GHOSTTY_KEY_C, "c", Array("\u{fffd}".utf8)),
            (GHOSTTY_KEY_D, "d", Array("é".utf8)), (GHOSTTY_KEY_E, "e", Array("e\u{301}".utf8))
        ]
        var data = Array("keybind=clear\nkey-remap=ctrl=super\nkey-remap=super=alt\n".utf8)
        for (index, (_, key, name)) in targets.enumerated() {
            let activate = index.isMultiple(of: 2) ? "activate_key_table" : "activate_key_table_once"
            data += Array("keybind=super+\(key)=\(activate):".utf8) + name + [10]
            data += Array("keybind=".utf8) + name + Array("/super+x=goto_tab:\(index + 1)\n".utf8)
            data += Array("keybind=".utf8) + name + Array("/ctrl+x=ignore\n".utf8)
            data += Array("keybind=".utf8) + name + Array("/alt+x=reset\n".utf8)
        }
        let bindings = ConfigurationBindings(ConfigurationFile(bytes: data, source: "tables"))
        #expect(bindings.diagnostics.isEmpty)
        let translated = KeyInput(key: GHOSTTY_KEY_Y, action: .repeatPress, mods: rightCtrl,
                                  consumedMods: ctrl, text: "x", unshifted: 121, composing: true)
        let other = KeyInput(key: GHOSTTY_KEY_X, mods: rightCtrl, text: "y", unshifted: 121)
        let alternate = KeyInput(key: GHOSTTY_KEY_Y, mods: command, text: "x")
        func first(_ entry: BindingTable.Entry?) -> BindingDeclaration.Action? {
            guard case .leaf(let leaf) = entry else { return nil }
            return leaf.actions.first
        }
        for (index, (key, text, name)) in targets.enumerated() {
            let selector = KeyInput(key: key, mods: ctrl, text: text)
            let target = try #require(first(bindings.binding(for: selector))?.parameter)
            #expect(target == name)
            let expected = Array("goto_tab:\(index + 1)".utf8)
            #expect(first(bindings.binding(for: translated, in: target))?.raw == expected)
            #expect(first(bindings.binding(for: alternate, in: target))?.name == "reset")
            #expect(bindings.binding(for: other, in: target) == nil)
            if let spelling = String(validating: name, as: UTF8.self) {
                #expect(first(bindings.binding(for: translated, in: spelling))?.raw == expected)
            }
        }
        #expect(bindings.binding(for: translated, in: [0xfd]) == nil)
        #expect(bindings.binding(for: translated) == nil)
        #expect(translated.mods == rightCtrl)
    }
}
