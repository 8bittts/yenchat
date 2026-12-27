import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationBindingScannerTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")

    private func leaf(_ entry: BindingTable.Entry?) throws -> BindingTable.Leaf {
        let found = try #require(entry)
        guard case .leaf(let result) = found else { throw BindingTable.ApplyError.invalidFormat }
        return result
    }

    @Test func configScannerGlobalSlashChoosesTheTableBeforeTheFlag() throws {
        let input = ConfigurationFile("""
        keybind=clear
        keybind=nav/b=new_tab
        keybind=global:/=ignore
        keybind=chain=reset
        """, source: "slash")
        var bindings = ConfigurationBindings(input)
        let slash = KeyInput(key: GHOSTTY_KEY_SLASH, text: "/")
        #expect(bindings.diagnostics == [.init(origin: .init(source: "slash", line: 3), issue: .invalidFormat)])
        #expect(bindings.table(named: "global:")?.entries.isEmpty == true)
        #expect(bindings.binding(for: slash) == nil)
        #expect(try leaf(bindings.binding(for: b, in: "nav")).actions.map(\.name) == ["new_tab", "reset"])

        bindings.apply(ConfigurationFile("""
        keybind=/=ignore
        keybind=global:ctrl+/=reset
        keybind=nav/global:/=new_tab
        keybind=global://=ignore
        """, source: "neighbors"))
        let chord = KeyInput(key: GHOSTTY_KEY_SLASH, mods: UInt16(GHOSTTY_MODS_CTRL), text: "/")
        #expect(bindings.diagnostics.count == 1)
        #expect(try leaf(bindings.binding(for: slash)).flags.isEmpty)
        #expect(try leaf(bindings.binding(for: chord)).flags == [.global])
        #expect(try leaf(bindings.binding(for: slash, in: "nav")).flags == [.global])
        #expect(try leaf(bindings.binding(for: slash, in: "global:")).flags.isEmpty)
    }

    @Test func configScannerOpaqueKeybindBytesSurviveQuotesAndChunkBoundaries() throws {
        let payload = (UInt8.min...UInt8.max).filter { $0 != 0x0a }
        var data = Array("\u{feff}keybind=clear\r\nkeybind=a=ignore\r\nkeybind = \"nav/b=text:".utf8)
        data += payload
        data += Array("\"\r\nkeybind=chain=esc:".utf8) + [0x80, 0]
        data += Array("\nkeybind=chain=reset".utf8)

        var file = ConfigurationFile()
        var iterator = data.makeIterator()
        var malformed: [[UInt8]] = []
        let status = file.append(source: "bytes", read: { iterator.next().map { [$0] } }) { token in
            if case .malformed(_, let key, let value?) = token, key == Array("keybind".utf8) {
                malformed.append(value)
            }
        }
        #expect(status == .endOfFile)
        #expect(malformed == [Array("nav/b=text:".utf8) + payload, Array("chain=esc:".utf8) + [0x80, 0]])
        #expect(file.entries.map(\.origin.line) == [1, 2, 5])
        let bindings = ConfigurationBindings(file)
        #expect(bindings.diagnostics.isEmpty)
        #expect(try leaf(bindings.binding(for: a)).actions.map(\.name) == ["ignore"])
        let nav = try leaf(bindings.binding(for: b, in: "nav"))
        #expect(nav.actions.map(\.name) == ["text", "esc", "reset"])
        #expect(nav.actions.first?.parameter == payload)
        #expect(nav.actions.first?.raw == Array("text:".utf8) + payload)
        #expect(nav.actions[1].parameter == [0x80, 0])
    }

    @Test func configScannerInvalidTriggerAndTypedBytesPreserveTheNamedParent() throws {
        var data = Array("keybind=clear\nkeybind=a=ignore\nkeybind=nav/b=text:".utf8)
        let payload: [UInt8] = [0xff, 0, 0x3d, 0x61, 0x2f, 0x3a, 0x80, 0x3e]
        data += payload
        data += Array("\nkeybind=ctrl+".utf8) + [0xff] + Array("=reset\nkeybind=chain=esc:".utf8)
        data += [0x80, 0] + Array("\nkeybind=chain=goto_tab:".utf8) + [0xc0, 0x80]
        data += Array("\nkeybind=chain=reset".utf8)
        let bindings = ConfigurationBindings(ConfigurationFile(bytes: data, source: "raw"))
        #expect(bindings.diagnostics.map(\.origin) == [.init(source: "raw", line: 4), .init(source: "raw", line: 6)])
        #expect(bindings.diagnostics.map(\.issue) == [.invalidFormat, .invalidFormat])
        #expect(try leaf(bindings.binding(for: a)).actions.map(\.name) == ["ignore"])
        let nav = try leaf(bindings.binding(for: b, in: "nav"))
        #expect(nav.actions.map(\.raw) == [
            Array("text:".utf8) + payload, Array("esc:".utf8) + [0x80, 0], Array("reset".utf8)
        ])
    }

    @Test func configScannerInvalidNamesAndTriggersKeepActionErrorPrecedenceAcrossFiles() throws {
        var bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\nkeybind=a=new_tab", source: "base"))
        var data = Array("keybind=nav/".utf8) + [0xff] + Array("=ignore\nkeybind=".utf8)
        data += [0xc0, 0x80] + Array("=missing_action\nkeybin".utf8) + [0xff]
        data += Array("d=clear\nkeybind=chain=text:".utf8) + [0xff]
        bindings.apply(ConfigurationFile(bytes: data, source: "next"))
        #expect(bindings.diagnostics.map(\.origin) == [.init(source: "next", line: 1), .init(source: "next", line: 2)])
        #expect(bindings.diagnostics.map(\.issue) == [.invalidFormat, .invalidAction])
        #expect(bindings.table(named: "nav")?.entries.isEmpty == true)
        let root = try leaf(bindings.binding(for: a))
        #expect(root.actions.map(\.name) == ["new_tab", "text"])
        #expect(root.actions.last?.parameter == [0xff])
    }
}
