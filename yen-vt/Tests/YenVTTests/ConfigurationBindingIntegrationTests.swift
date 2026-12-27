import Darwin
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationBindingIntegrationTests {
    private func withHome(_ body: (String) throws -> Void) throws {
        let scratch = try #require(getenv("YEN_VT_SCRATCH"))
        let path = try #require(String(validatingCString: scratch))
        try #require(path.hasPrefix("/") && path != "/")
        let home = URL(filePath: path, directoryHint: .isDirectory).resolvingSymlinksInPath()
            .appending(path: "bindings-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer {
            do { try FileManager.default.removeItem(at: home) }
            catch { Issue.record("Cannot remove the key binding fixture") }
        }
        try body(home.path)
    }

    private func write(_ bytes: [UInt8], to path: String) throws {
        let file = URL(filePath: path, directoryHint: .notDirectory)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(bytes).write(to: file, options: .atomic)
    }

    private func read(_ roots: ConfigurationRoots) -> ConfigurationBindings {
        let load = roots.read()
        #expect(load.diagnostics.isEmpty)
        #expect(load.file.errors.isEmpty)
        return ConfigurationBindings(load.file)
    }

    private func leaf(_ entry: BindingTable.Entry?) -> BindingTable.Leaf? {
        guard case .leaf(let value) = entry else { return nil }
        return value
    }

    @Test func configurationRootsChainThroughBinaryIncludesAndKeepRejectedBindingOrigins() throws {
        try withHome { home in
            let xdg = home + "/xdg/yen/"
            let support = home + "/Library/Application Support"
            let app = support + "/com.yenchat.yen/"
            let first = "\u{feff}# root\r\nkeybind=clear\r\nkeybind=/=ignore\r\nconfig-file=keys/child\r\n"
                + "keybind=nav/unconsumed:control+x>b=goto_tab:9\r\n"
            try write(Array(first.utf8), to: xdg + "config")
            try write(Array("# modern\nkeybind=chain=new_window\nkeybind=global:/=ignore".utf8), to: xdg + "config.yen")
            try write(Array("keybind=chain=reset\nconfig-file=more".utf8), to: app + "config")
            try write(Array(Fixture.chainedBinding("close_surface").utf8), to: app + "config.yen")
            let payload: [UInt8] = [0xff, 0, 0x3d, 0x3a, 0x2f]
            var child = Array("# included\nkeybind=chain=text:".utf8) + payload
            child += Array("\nkeybind=ctrl+".utf8) + [0xff] + Array("=ignore\nconfig-file=nested".utf8)
            try write(child, to: xdg + "keys/child")
            try write(Array("keybind=chain=new_tab".utf8), to: app + "more")
            let last = "keybind=chain=close_window\nkeybind=global:ctrl+/=reset\nkeybind=nav/global:/=new_tab"
            try write(Array(last.utf8), to: xdg + "keys/nested")

            let bindings = read(ConfigurationRoots(environment: ["XDG_CONFIG_HOME": home + "/xdg"],
                homeDirectory: home, applicationSupportDirectory: support, bundleIdentifier: "com.yenchat.yen"))
            #expect(bindings.diagnostics == [
                .init(origin: .init(source: xdg + "config.yen", line: 3), issue: .invalidFormat),
                .init(origin: .init(source: xdg + "keys/child", line: 3), issue: .invalidFormat)
            ])
            #expect(bindings.table(named: "global:")?.entries.isEmpty == true)
            let slash = KeyInput(key: GHOSTTY_KEY_SLASH, text: "/")
            let control = UInt16(GHOSTTY_MODS_CTRL)
            let chord = KeyInput(key: GHOSTTY_KEY_SLASH, mods: control, text: "/")
            #expect(bindings.root.entries.count == 2)
            #expect(leaf(bindings.binding(for: slash))?.actions.first?.name == "ignore")
            #expect(leaf(bindings.binding(for: chord))?.flags == [.global])
            #expect(leaf(bindings.binding(for: slash, in: "nav"))?.actions.first?.name == "new_tab")
            let prefix = KeyInput(key: GHOSTTY_KEY_X, mods: control, text: "x")
            guard case .leader(let children) = bindings.binding(for: prefix, in: "nav") else {
                Issue.record("Expected the named sequence from the first root")
                return
            }
            let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")
            let sequence = try #require(leaf(b.binding(in: children)))
            #expect(sequence.flags == [.unconsumed])
            #expect(sequence.triggers.map(\.spelling) == ["control+x", "b"])
            #expect(sequence.actions.map(\.name) == [
                "goto_tab", "new_window", "reset", "close_surface", "text", "new_tab", "close_window"
            ])
            #expect(sequence.actions.first { $0.name == "text" }?.parameter == payload)
        }
    }

    @Test func configurationFreshReadsInstallAndRemoveSettingsRemapsWithoutRetainingErrors() throws {
        try withHome { home in
            let roots = ConfigurationRoots(environment: ["HOME": home], homeDirectory: home,
                applicationSupportDirectory: home + "/Library/Application Support", bundleIdentifier: "com.yenchat.yen")
            let path = home + "/.config/yen/"
            let command = UInt16(GHOSTTY_MODS_SUPER)
            let d = KeyInput(key: GHOSTTY_KEY_D, mods: command, text: "d")
            let y = KeyInput(key: GHOSTTY_KEY_Y, mods: command, text: "y")
            let original = read(roots)
            #expect(original.root.entries.count == 95)
            #expect(leaf(original.binding(for: d))?.actions.first?.raw == Array("new_split:right".utf8))
            #expect(original.binding(for: y) == nil)

            try write(Array("config-file=keys".utf8), to: path + "config.yen")
            let edits = "keybind=super+d=unbind\nkeybind=super+y=new_split:right\nkeybind=chain=reset\n"
                + "keybind=nav/a=new_tab\nkeybind=ctrl+ctrl+a=ignore"
            try write(Array(edits.utf8), to: path + "keys")
            let edited = read(roots)
            #expect(edited.binding(for: d) == nil)
            #expect(leaf(edited.binding(for: y))?.actions.map(\.raw) == [Array("new_split:right".utf8), Array("reset".utf8)])
            #expect(edited.table(named: "nav")?.entries.count == 1)
            #expect(edited.diagnostics == [.init(origin: .init(source: path + "keys", line: 5), issue: .invalidFormat)])

            try write(Array("# removed".utf8), to: path + "keys")
            let restored = read(roots)
            #expect(restored.diagnostics.isEmpty)
            #expect(restored.table(named: "nav") == nil)
            #expect(restored.root.entries.count == 95)
            #expect(leaf(restored.binding(for: d))?.actions.first?.raw == Array("new_split:right".utf8))
            #expect(restored.binding(for: y) == nil)
            #expect(edited.binding(for: d) == nil)
            #expect(leaf(edited.binding(for: y))?.actions.count == 2)
        }
    }

    @Test func activationParametersSelectOriginalTableBytesAcrossReload() throws {
        try withHome { home in
            let roots = ConfigurationRoots(environment: ["HOME": home], homeDirectory: home,
                                           applicationSupportDirectory: home + "/Support",
                                           bundleIdentifier: "com.yenchat.yen")
            let path = home + "/.config/yen/config.yen"
            let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
            let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")
            let names: [[UInt8]] = [[0xff], [0xfe], Array("\u{fffd}".utf8)]
            var input = Array("keybind=clear\nkeybind=a=activate_key_table:".utf8)
            input += names[0] + Array("\nkeybind=b=activate_key_table_once:".utf8) + names[1] + [10]
            for (index, name) in names.enumerated() {
                input += Array("keybind=".utf8) + name + Array("/a=goto_tab:\(index + 1)\n".utf8)
            }
            try write(input, to: path)
            let bindings = read(roots)
            #expect(bindings.diagnostics.isEmpty)
            for (index, trigger) in [a, b].enumerated() {
                let target = try #require(leaf(bindings.binding(for: trigger))?.actions.first?.parameter)
                #expect(target == names[index])
                let match = leaf(bindings.binding(for: a, in: target))
                #expect(match?.actions.first?.raw == Array("goto_tab:\(index + 1)".utf8))
            }
            #expect(leaf(bindings.binding(for: a, in: "\u{fffd}"))?.actions.first?.raw == Array("goto_tab:3".utf8))
            try write(Array("keybind=clear\nkeybind=a=reset".utf8), to: path)
            let replaced = read(roots)
            #expect(leaf(replaced.binding(for: a))?.actions.first?.name == "reset")
            #expect(replaced.binding(for: a, in: names[0]) == nil)
        }
    }
}
