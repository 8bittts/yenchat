import Darwin
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationThemeHandoffTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
    private let b = KeyInput(key: GHOSTTY_KEY_B, mods: UInt16(GHOSTTY_MODS_CTRL), text: "b")

    private func raw(_ entry: BindingTable.Entry?) -> [[UInt8]] {
        guard case .leaf(let leaf) = entry else { return [] }
        return leaf.actions.map(\.raw)
    }

    private func read(_ bytes: [UInt8]) -> ConfigurationTraversal.Reader {
        var input = Optional(bytes)
        return {
            defer { input = nil }
            return input
        }
    }

    @Test func vtHandoffCarriesOpaqueTablesRemapsAndChainThroughRelativeInclude() throws {
        let root = Array("/cfg/config".utf8)
        let child = Array("/cfg/child".utf8)
        let theme = Array("/user/Layer".utf8)
        let name: [UInt8] = [0xff]
        let payload: [UInt8] = [0x80,0,61,47]
        var layer = Array("keybind=clear\nkey-remap=ctrl=super\nkeybind=a=activate_key_table:".utf8) + name
        layer += Array("\nkeybind=\u{fffd}/super+b=ignore\nkeybind=".utf8) + name + Array("/super+b=text:".utf8) + payload
        layer += Array("\nkeybind=chain=reset\ntheme=Other\nconfig-file=trap\nkey-remap=ctrl=".utf8) + [0xfe]
        let first = Array("keybind=chain=new_tab\ntheme=Layer\nconfig-file=child\nkeybind=a=bad_action".utf8)
        let last = Array("keybind=chain=esc:".utf8) + [0xff,0] + Array("\nkeybind".utf8)
        var attempts = [[UInt8]]()
        let load = ConfigurationTraversal(rootBytes: root, resolveRelative: { _,_ in .failure(.missing) }) { path in
            attempts.append(path)
            if path == root { return .success(read(first)) }
            if path == child { return .success(read(last)) }
            return .failure(.missing)
        }
        let selected = load.resolvingTheme(.light, paths: .init(user: "/user", bundled: nil, home: nil)) { path in
            attempts.append(path)
            return .success(read(layer))
        }
        let bindings = ConfigurationBindings(selected.file)
        #expect(attempts == [root,child,theme])
        #expect(selected.entries == selected.file.entries)
        #expect(raw(bindings.binding(for: a)) == [Array("activate_key_table:".utf8) + name])
        #expect(raw(bindings.binding(for: b, in: name)) == [
            Array("text:".utf8) + payload, Array("reset".utf8), Array("new_tab".utf8), Array("esc:".utf8) + [0xff,0]
        ])
        #expect(raw(bindings.binding(for: b, in: "\u{fffd}")) == [Array("ignore".utf8)])
        #expect(bindings.diagnostics == [
            .init(origin: .init(source: "/user/Layer", line: 9), issue: .invalidRemap(Array("ctrl=".utf8) + [0xfe])),
            .init(origin: .init(source: "/cfg/config", line: 4), issue: .invalidAction),
            .init(origin: .init(source: "/cfg/child", line: 2), issue: .valueRequired)
        ])
    }

    @Test func vtHandoffAppliesByteVariationsResetsAndFileIssuesInSourceOrder() throws {
        var theme = Array("font-feature=+liga\nfont-variation=".utf8) + [0xff,97,98,99]
        theme += Array("=401\nfont-variation-bold=wght=500\nfont-variation-italic=slnt=9\n".utf8)
        theme += Array("font-variation-bold-italic=wdth=80\nfont-variation=bad=3\nmacos-option-as-alt=right".utf8)
        var settings = Array("font-feature=-kern\nfont-variation-bold=\ntheme=Base\nfont-variation-italic=".utf8)
        settings += [0xfe,98,99,100] + Array("=7\nfont-feature\nconfig-file=/end".utf8)
        let last = Array("font-variation-bold=wght=650\nfont-variation-bold-italic=\nfont-size=".utf8) + [0xff]
        let traversal = ConfigurationTraversal(rootBytes: Array("/main".utf8), resolveRelative: { _,_ in .failure(.missing) }) {
            .success(read($0 == Array("/main".utf8) ? settings : last))
        }
        let result = traversal.resolvingTheme(.dark, paths: .init(user: "/user", bundled: nil, home: nil)) { _ in
            .success(read(theme))
        }
        let file = result.file
        #expect(file.fontFeatures.resolved(includingDefaults: false).map(\.value) == [1,0])
        #expect(file.fontVariations[.regular].map(\.tag) == [[0xff,97,98,99]])
        #expect(file.fontVariations[.bold].map(\.value) == [650])
        #expect(file.fontVariations[.italic].map(\.tag) == [Array("slnt".utf8), [0xfe,98,99,100]])
        #expect(file.fontVariations[.boldItalic].isEmpty)
        #expect(file.optionAsAlt.resolved(layoutID: nil) == .right)
        #expect(file.errors == [
            .init(origin: .init(source: "/user/Base", line: 6), issue: .fontVariation(.regular, .invalidValue)),
            .init(origin: .init(source: "/main", line: 5), issue: .fontFeatureValueRequired),
            .init(origin: .init(source: "/end", line: 3), issue: .invalidUTF8(key: "font-size"))
        ])
        #expect(traversal.file.fontVariations[.regular].isEmpty)
    }

    @Test func vtHandoffRetainsPartialReadsAndKeepsIssueChannelsSeparate() throws {
        let paths = ConfigurationTheme.Paths(user: "/themes", bundled: "/packaged", home: nil)
        let root = Array("theme=Sky\ntheme=light:Bad\nconfig-file=/missing\nkeybind=b=ignore\n".utf8)
        let bytes = root + Array(repeating: 97, count: 4095)
        let load = ConfigurationTraversal(rootBytes: Array("/settings".utf8), resolveRelative: { _,_ in .failure(.missing) }) {
            $0 == Array("/settings".utf8) ? .success(read(bytes)) : .failure(.missing)
        }
        var opens = 0
        let input = read(Array("keybind=clear\nkeybind=a=reset\nmacos-option-as-alt=bad\nkeybind=clear".utf8))
        let result = load.resolvingTheme(.light, paths: paths) { _ in
            opens += 1
            return .success {
                guard let chunk = try input() else { throw ConfigurationTraversal.Failure.denied }
                return chunk
            }
        }
        #expect(opens == 1)
        #expect(raw(ConfigurationBindings(result.file).binding(for: a)) == [Array("reset".utf8)])
        #expect(result.traversalDiagnostics == [.init(origin: .init(source: "/settings", line: 3), issue: .open("/missing", .missing))])
        #expect(result.diagnostics == [
            .init(origin: .init(source: "/settings", line: 2), issue: .invalidValue),
            .init(origin: .init(source: "/themes/Sky", line: 4), issue: .readFailure)
        ])
        #expect(result.file.diagnostics.map(\.origin) == [.init(source: "/themes/Sky", line: 3), .init(source: "/settings", line: 5)])
        #expect(result.file.errors.count == 1)
    }

    @Test func vtHandoffReloadAndAppearanceAlwaysStartWithFreshBindings() throws {
        let env = try #require(getenv("YEN_VT_SCRATCH"))
        let scratch = try #require(String(validatingCString: env))
        try #require(scratch.hasPrefix("/") && scratch != "/")
        let home = scratch + "/theme-\(UUID().uuidString)"
        let dir = URL(filePath: home, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer {
            do { try FileManager.default.removeItem(at: dir) }
            catch { Issue.record("Could not remove isolated theme fixture") }
        }
        func write(_ text: String, _ name: String) throws {
            try Data(text.utf8).write(to: dir.appending(path: name), options: .atomic)
        }
        try write("theme=light:Day,dark:Night\nconfig-file=child", "root")
        try write("keybind=chain=reset", "child")
        try write("keybind=clear\nkey-remap=ctrl=super\nkeybind=super+b=ignore\nkeybind", "Day")
        try write("keybind=clear\nkeybind=ctrl+b=new_window", "Night")
        let roots = ConfigurationRoots(environment: ["YEN_CONFIG_PATH":home + "/root"], homeDirectory: home,
                                       applicationSupportDirectory: home, bundleIdentifier: nil)
        let paths = ConfigurationTheme.Paths(user: home, bundled: nil, home: home)
        let saved = roots.read()
        func bindings(_ load: ConfigurationTraversal, _ appearance: ConfigurationTheme.Appearance) -> ConfigurationBindings {
            ConfigurationBindings(load.resolvingTheme(appearance, paths: paths).file)
        }
        let first = bindings(saved, .light)
        #expect(raw(first.binding(for: b)) == [Array("ignore".utf8),Array("reset".utf8)])
        #expect(first.diagnostics.map(\.origin) == [.init(source: home + "/Day", line: 4)])
        try write("key-remap=\nkeybind=clear\nkeybind=ctrl+b=close_window", "child")
        let dark = bindings(saved, .dark)
        #expect(raw(dark.binding(for: b)) == [Array("new_window".utf8),Array("reset".utf8)])
        #expect(dark.diagnostics.isEmpty)
        let changed = bindings(roots.read(), .light)
        #expect(raw(changed.binding(for: b)) == [Array("close_window".utf8)])
        try write("theme=Absent\nkeybind=clear", "root")
        let absent = roots.read().resolvingTheme(.light, paths: paths)
        #expect(absent.path == nil && absent.diagnostics.count == 1)
        #expect(ConfigurationBindings(absent.file).root.entries.isEmpty)
        try write("theme=Day\ntheme=\nkeybind=clear", "root")
        let reset = bindings(roots.read(), .light)
        #expect(reset.diagnostics.isEmpty && reset.root.entries.isEmpty)
        #expect(raw(first.binding(for: b)) == [Array("ignore".utf8),Array("reset".utf8)])
    }

    @Test func vtHandoffAttributesReaderCausesWithoutRepeatingWarnings() throws {
        typealias Load = ConfigurationTraversal
        func interrupted(_ first: String, _ cause: Load.Failure) -> Load.Reader {
            let input = read(Array(first.utf8))
            return {
                guard let bytes = try input() else { throw cause }
                return bytes
            }
        }
        let root = Array("/config".utf8)
        let load = Load(rootBytes: root, resolveRelative: { _, _ in .failure(.missing) }) { path in
            if path == root { return .success(interrupted("theme=/config\nconfig-file=/child\npartial", .other)) }
            return .success(interrupted("keybind=clear\npartial", .denied))
        }
        let paths = ConfigurationTheme.Paths(user: "/themes", bundled: nil, home: nil)
        let result = load.resolvingTheme(.light, paths: paths) { _ in
            .success(interrupted("font-feature=+liga\n# note\npartial", .denied))
        }
        let shared = ConfigurationFile.Origin(source: "/config", line: 3)
        let child = ConfigurationFile.Origin(source: "/child", line: 2)
        #expect(result.diagnostics == [.init(origin: shared, issue: .readFailure)])
        #expect(result.traversalDiagnostics == [
            .init(origin: shared, issue: .readFailure), .init(origin: child, issue: .readFailure)
        ])
        #expect(result.file.diagnostics.isEmpty)
        let failures = result.file.readFailures
        #expect(failures.map(\.origin) == [shared, shared, child])
        #expect(failures.map(\.kind) == [.theme, .configuration, .configuration])
        #expect(failures.map { $0.cause as? Load.Failure } == [.denied, .other, .denied])
        let retry = load.resolvingTheme(.light, paths: paths) { _ in .success(read([])) }
        #expect(retry.file.readFailures.map(\.origin) == [shared, child])
        #expect(retry.diagnostics.isEmpty)
    }
}
