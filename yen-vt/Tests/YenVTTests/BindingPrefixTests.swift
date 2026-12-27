import GhosttyVt
import Testing
@testable import YenVT

struct BindingPrefixTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 97)
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b", unshifted: 98)
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c", unshifted: 99)
    private let leader = BindingResolution(.consumed, prefix: .extend)
    private let passThrough = BindingResolution(.proceed, performed: true, prefix: .flush)

    private func settings(_ lines: String) throws -> ConfigurationBindings {
        let bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\n" + lines, source: "local"))
        try #require(bindings.diagnostics.isEmpty)
        return bindings
    }

    @Test func vtPrefixOnlyAnInstalledReloadDropsThePendingLeader() throws {
        var original = BindingSequence(try settings("keybind=unconsumed:a>b=reload_config"))
        let replacement = try settings("keybind=a=ignore")
        let first = try original.resolve(a)
        try #require(first == leader)
        var reported = original
        #expect(try reported.resolve(b, results: [.performed]) == passThrough)
        for install in [false, true] {
            var keys = original
            var calls: [String] = []
            let result = try keys.dispatch(b) { action, cursor in
                calls.append(action.name)
                if install { cursor.reload(replacement) }
                return .performed
            }
            #expect(calls == ["reload_config"])
            #expect(!keys.isActive)
            if install {
                #expect(result == BindingResolution(.proceed, performed: true, prefix: .drop))
                #expect(try keys.resolve(a, results: [.performed]) == BindingResolution(.ignored, performed: true))
            } else {
                #expect(result == passThrough)
                #expect(try keys.resolve(a) == leader)
            }
        }
    }

    @Test func vtPrefixReloadKeepsTheOuterChainAndMappedTriggerAcrossReentry() throws {
        let replacement = try settings("keybind=ctrl+b=ignore\nkeybind=c>c=ignore")
        var press = b
        press.mods = UInt16(GHOSTTY_MODS_CTRL)
        let cases: [(String, BindingResolution)] = [
            ("unconsumed:super+b", passThrough),
            ("unconsumed:a>super+b", passThrough),
            ("a>super+b", .init(.consumed, performed: true, prefix: .drop)),
        ]
        let followUp = "previous_tab"
        for (trigger, expected) in cases {
            var keys = BindingSequence(try settings("""
            key-remap=ctrl=super
            keybind=\(trigger)=reload_config
            keybind=chain=\(followUp)
            """))
            if trigger.contains(">") {
                let first = try keys.resolve(a)
                try #require(first == leader)
            }
            var calls: [String] = []
            let result = try keys.dispatch(press) { action, cursor in
                calls.append(action.name)
                guard action.name == "reload_config" else { return .unavailable }
                cursor.reload(replacement)
                let nested = try? cursor.resolve(c)
                #expect(nested == leader)
                return .performed
            }
            #expect(calls == ["reload_config", "previous_tab"])
            #expect(result == expected, "\(trigger)")
            #expect(!keys.isActive)
            var up = press
            up.action = .release
            up.text = ""
            #expect(try keys.resolve(up) == BindingResolution(.proceed))
            up.mods = UInt16(GHOSTTY_MODS_SUPER)
            #expect(try keys.resolve(up) == BindingResolution(expected.effect))
        }
    }

    @Test func vtPrefixEndFlushesOnlyLeadersQueuedBeforeItsCallback() throws {
        let end = "end_key_sequence"
        let activate = "activate_key_table:nav"
        let drop = BindingResolution(.consumed, performed: true, prefix: .drop)
        let flush = BindingResolution(.consumed, performed: true, prefix: .flush)
        let cases: [(trigger: String, endFirst: Bool, atEnd: String, output: String, result: BindingResolution)] = [
            ("b", true, "", "", drop),
            ("b", false, "c", "c", flush),
            ("a>b", true, "a", "a", drop),
            ("a>b", false, "ac", "ac", flush),
            ("unconsumed:b", true, "", "c", passThrough),
            ("unconsumed:b", false, "c", "c", passThrough),
        ]
        for (trigger, endFirst, atEnd, output, expected) in cases {
            let actions = endFirst ? [end, activate] : [activate, end]
            var keys = BindingSequence(try settings("""
            keybind=\(trigger)=\(actions[0])
            keybind=chain=\(actions[1])
            keybind=nav/c>c=ignore
            """))
            var queued = ""
            var sent = ""
            if trigger.contains(">") {
                let first = try keys.resolve(a)
                try #require(first == leader)
                queued = a.text
                var reported = keys
                let reports: [BindingResolution.Result] = endFirst ? [.performed, .failed] : [.failed, .performed]
                #expect(try reported.resolve(b, results: reports) == flush)
            }
            var calls: [String] = []
            let result = try keys.dispatch(b) { action, cursor in
                calls.append(String(decoding: action.raw, as: UTF8.self))
                switch action.name {
                case "end_key_sequence":
                    sent += queued
                    queued = ""
                    return .performed
                case "activate_key_table":
                    guard let name = action.parameter, cursor.activateTable(name) else { return .unavailable }
                    let nested = try? cursor.dispatch(c) { _, _ in
                        Issue.record("The table leader ran a leaf action")
                        return .failed
                    }
                    #expect(nested == leader)
                    if nested?.prefix == .extend { queued += c.text }
                    return .performed
                default: return .failed
                }
            }
            #expect(calls == actions)
            #expect(sent == atEnd)
            #expect(result == expected, "\(trigger), end first \(endFirst)")
            if result.prefix == .flush { sent += queued }
            #expect(sent == output)
            #expect(!keys.isActive)
        }
    }
}
