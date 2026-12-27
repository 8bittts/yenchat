import GhosttyVt
import Testing
@testable import YenVT

struct NestedDrainTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 97)
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b", unshifted: 98)
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c", unshifted: 99)
    private let d = KeyInput(key: GHOSTTY_KEY_D, text: "d", unshifted: 100)

    private func check(_ binding: String, then tail: String? = nil, output: String) throws {
        let chain = tail.map { "keybind=chain=\($0)" } ?? ""
        let bindings = ConfigurationBindings(ConfigurationFile("""
        keybind=clear
        keybind=a>b=activate_key_table:nav
        \(chain)
        keybind=nav/\(binding)
        keybind=inner/unconsumed:d=deactivate_key_table
        """, source: "local"))
        try #require(bindings.diagnostics.isEmpty)
        var keys = BindingSequence(bindings)
        let first = try keys.resolve(a)
        try #require(first.prefix == .extend)
        var queued = a.text
        var sent = ""
        var deactivated = false
        var drainedBy: String?

        func deliver(_ result: BindingResolution, _ key: KeyInput) {
            if result.prefix == .flush { sent += queued }
            if result.prefix == .flush || result.prefix == .drop { queued = "" }
            if result.effect == .proceed { sent += key.text }
        }

        func perform(_ action: BindingDeclaration.Action, _ cursor: inout BindingSequence) -> BindingResolution.Result {
            switch action.name {
            case "activate_key_table":
                guard let name = action.parameter, cursor.activateTable(name) else { return .unavailable }
                let key = name == Array("nav".utf8) ? c : d
                guard let nested = try? cursor.dispatch(key, perform: perform) else { return .failed }
                deliver(nested, key)
            case "deactivate_key_table":
                deactivated = cursor.deactivateTable()
                if !deactivated { return .unavailable }
            case "end_key_sequence":
                drainedBy = action.name
                sent += queued
                queued = ""
            case "reload_config":
                drainedBy = action.name
                queued = ""
                cursor.reload(ConfigurationBindings(ConfigurationFile("keybind=clear", source: "local")))
            default: return .failed
            }
            return .performed
        }

        let outer = try keys.dispatch(b, perform: perform)
        #expect(deactivated)
        #expect(drainedBy == tail)
        #expect(sent == output)
        deliver(outer, b)
        #expect(sent == output)
        #expect(queued.isEmpty)
    }

    @Test func vtNestedDrainFlushesBeforePassingThroughTheNestedKey() throws {
        try check("unconsumed:c=deactivate_key_table", output: "ac")
        try check("unconsumed:c=deactivate_key_table", then: "end_key_sequence", output: "ac")
        try check("unconsumed:c=deactivate_key_table", then: "reload_config", output: "ac")
    }

    @Test func vtNestedDrainDropsBeforeTheOuterEndCanFlush() throws {
        try check("c=deactivate_key_table", then: "end_key_sequence", output: "")
    }

    @Test func vtNestedDrainFlushesBeforeEitherReentrantKeyReturns() throws {
        try check("unconsumed:c=activate_key_table:inner", output: "adc")
    }

    @Test func vtNestedMissAloneOwnsThePendingBytes() throws {
        let x = KeyInput(key: GHOSTTY_KEY_X, text: "x", unshifted: 120)
        for ignore in [false, true] {
            let fallback = ignore ? "\nkeybind=nav/catch_all=ignore" : ""
            let bindings = ConfigurationBindings(ConfigurationFile("""
            keybind=clear
            keybind=a>b=activate_key_table:nav
            keybind=nav/c>d=reset
            """ + fallback, source: "nested"))
            try #require(bindings.diagnostics.isEmpty)
            var keys = BindingSequence(bindings)
            let leader = try keys.resolve(a)
            try #require(leader == BindingResolution(.consumed, prefix: .extend))
            var nested: [BindingResolution] = []
            let outer = try keys.dispatch(b) { action, cursor in
                guard let name = action.parameter, cursor.activateTable(name),
                      let second = try? cursor.resolve(c),
                      let miss = try? cursor.resolve(x) else { return .failed }
                nested = [second, miss]
                return .performed
            }
            let last = ignore ? BindingResolution(.ignored, prefix: .drop)
                              : BindingResolution(.proceed, prefix: .flush)
            #expect(nested == [leader, last])
            #expect(outer == BindingResolution(.consumed, performed: true))
            #expect(!keys.isActive)
        }
    }
}
