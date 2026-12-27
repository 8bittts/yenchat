import GhosttyVt
import Testing
@testable import YenVT

struct BindingDispatchTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 97)
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b", unshifted: 98)
    private let nav = Array("nav".utf8)

    private func settings(_ lines: String) -> ConfigurationBindings {
        let bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\n" + lines, source: "local"))
        #expect(bindings.diagnostics.isEmpty)
        return bindings
    }

    private func release(_ press: KeyInput) -> KeyInput {
        var event = press
        event.action = .release
        event.text = ""
        return event
    }

    private func activate(_ action: BindingDeclaration.Action, _ cursor: inout BindingSequence) -> BindingResolution.Result {
        #expect(action.name == "activate_key_table")
        guard let name = action.parameter else {
            Issue.record("Missing activation target")
            return .failed
        }
        return cursor.activateTable(name) ? .performed : .unavailable
    }

    @Test func vtDispatchActivationKeepsTheSelectedLeafAndRelease() throws {
        var keys = BindingSequence(settings("keybind=a=activate_key_table:nav\nkeybind=nav/a=ignore"))
        let press = try keys.dispatch(a, perform: activate)
        #expect(press == BindingResolution(.consumed, performed: true))
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        guard case .leaf(let next) = keys.lookup(a) else {
            Issue.record("Missing shadowing binding")
            return
        }
        #expect(next.actions.map(\.name) == ["ignore"])
    }

    @Test func vtDispatchOneShotPopPrecedesReactivationOfTheSameTable() throws {
        var keys = BindingSequence(settings("keybind=nav/a=activate_key_table:nav\nkeybind=nav/b=ignore"))
        try #require(keys.activateTable(nav, once: true) == true)
        let press = try keys.dispatch(a, perform: activate)
        #expect(press == BindingResolution(.consumed, performed: true))
        let next = try keys.dispatch(b) { action, _ in
            #expect(action.name == "ignore")
            return .performed
        }
        #expect(next == BindingResolution(.ignored, performed: true))
        #expect(keys.deactivateTable() == true)
        #expect(keys.deactivateTable() == false)
    }

    @Test func vtDispatchReentrySeesClearedPrefixAndReleaseAndUpdatesTheLiveStack() throws {
        var keys = BindingSequence(settings("""
        keybind=b=reset
        keybind=a>b=activate_key_table:nav
        keybind=nav/a=deactivate_key_table
        """))
        _ = try keys.resolve(b, results: [.performed])
        #expect(try keys.resolve(a) == BindingResolution(.consumed, prefix: .extend))
        let result = try keys.dispatch(b) { action, cursor in
            #expect(!cursor.isActive)
            let previous = try? cursor.resolve(release(b))
            #expect(previous == BindingResolution(.proceed))
            let activated = activate(action, &cursor)
            let nested = try? cursor.dispatch(a) { inner, state in
                #expect(inner.name == "deactivate_key_table")
                return state.deactivateTable() ? .performed : .unavailable
            }
            #expect(nested == BindingResolution(.consumed, performed: true, prefix: .drop))
            return activated
        }
        #expect(result == BindingResolution(.consumed, performed: true))
        #expect(keys.deactivateTable() == false)
        #expect(try keys.resolve(release(b)) == BindingResolution(.consumed))
        #expect(try keys.resolve(release(a)) == BindingResolution(.proceed))
    }

    @Test func vtDispatchReloadRetainsTheMappedPressAndOriginalChain() throws {
        var keys = BindingSequence(settings("""
        key-remap=ctrl=super
        key-remap=super=alt
        keybind=performable:super+a=previous_tab
        keybind=chain=reload_config
        keybind=chain=activate_key_table:nav
        keybind=chain=next_tab
        """))
        let replacement = settings("keybind=ctrl+a=ignore\nkeybind=nav/b=ignore")
        var press = a
        press.mods = UInt16(GHOSTTY_MODS_CTRL)
        var calls: [String] = []
        let result = try keys.dispatch(press) { action, cursor in
            calls.append(action.name)
            switch action.name {
            case "previous_tab": return .failed
            case "reload_config":
                cursor.reload(replacement)
                return .performed
            case "activate_key_table": return activate(action, &cursor)
            default: return .unavailable
            }
        }
        #expect(calls == ["previous_tab", "reload_config", "activate_key_table", "next_tab"])
        #expect(result == BindingResolution(.consumed, performed: true))
        #expect(keys.deactivateTable() == true)
        #expect(try keys.resolve(release(press)) == BindingResolution(.proceed))
        press.mods = UInt16(GHOSTTY_MODS_SUPER)
        #expect(try keys.resolve(release(press)) == BindingResolution(.consumed))
    }

    @Test func vtDispatchRejectsNonlocalActionsBeforePoppingOrCallingBack() throws {
        for scope in ["global", "all"] {
            var keys = BindingSequence(settings("keybind=nav/\(scope):a=new_tab"))
            try #require(keys.activateTable(nav, once: true) == true)
            var calls = 0
            #expect(throws: BindingResolution.Error.nonlocalBinding) {
                try keys.dispatch(a) { _, _ in
                    calls += 1
                    return .performed
                }
            }
            #expect(calls == 0)
            #expect(keys.deactivateTable() == true)
        }
    }

    @Test func vtDispatchCompletesTheReentrantLeaderFromTheActivatedTable() throws {
        for passThrough in [false, true] {
            let flags = passThrough ? "unconsumed:" : ""
            var keys = BindingSequence(settings("""
            keybind=\(flags)a=activate_key_table:nav
            keybind=nav/b>b=ignore
            """))
            let result = try keys.dispatch(a) { action, cursor in
                let activated = activate(action, &cursor)
                let nested = try? cursor.dispatch(b) { _, _ in
                    Issue.record("Leader executed an action")
                    return .failed
                }
                #expect(nested == BindingResolution(.consumed, prefix: .extend))
                return activated
            }
            let expected = BindingResolution(passThrough ? .proceed : .consumed, performed: true,
                                             prefix: passThrough ? .flush : .drop)
            #expect(result == expected)
            #expect(!keys.isActive)
            #expect(try keys.resolve(b) == BindingResolution(.consumed, prefix: .extend))
        }
    }

    @Test func vtDispatchUnconsumedOuterRetainsNestedRemappedOneShotRelease() throws {
        var keys = BindingSequence(settings("""
        key-remap=ctrl=super
        key-remap=super=alt
        keybind=unconsumed:a=activate_key_table_once:nav
        keybind=nav/super+b=reset
        """))
        var press = b
        press.mods = UInt16(GHOSTTY_MODS_CTRL)
        let up = release(press)
        let outer = try keys.dispatch(a) { action, cursor in
            #expect(action.name == "activate_key_table_once")
            guard let name = action.parameter, name == nav,
                  cursor.activateTable(name, once: true) else { return .unavailable }
            let nested = try? cursor.dispatch(press) { inner, _ in
                #expect(inner.name == "reset")
                return .performed
            }
            #expect(nested == BindingResolution(.consumed, performed: true))
            #expect(cursor.lookup(press) == nil)
            let beforeReturn = try? cursor.resolve(up)
            #expect(beforeReturn == BindingResolution(.consumed))
            return .performed
        }
        #expect(outer == BindingResolution(.proceed, performed: true))
        #expect(keys.deactivateTable() == false)
        #expect(try keys.resolve(release(a)) == BindingResolution(.proceed))
        #expect(try keys.resolve(up) == BindingResolution(.consumed))
        var other = up
        other.mods = UInt16(GHOSTTY_MODS_SUPER)
        #expect(try keys.resolve(other) == BindingResolution(.proceed))
        #expect(try keys.resolve(up) == BindingResolution(.consumed))
    }
}
