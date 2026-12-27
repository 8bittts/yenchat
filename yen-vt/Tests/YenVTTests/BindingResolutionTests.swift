import GhosttyVt
import Testing
@testable import YenVT

struct BindingResolutionTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 97)
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b", unshifted: 98)
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c", unshifted: 99)
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)

    private func release(_ key: KeyInput) -> KeyInput {
        var event = key
        event.action = .release
        event.text = ""
        return event
    }

    private func settings(_ lines: String) -> ConfigurationBindings {
        let bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\n" + lines, source: "bindings"))
        #expect(bindings.diagnostics.isEmpty)
        return bindings
    }

    private func shortcuts(_ definitions: String...) -> ConfigurationBindings {
        settings(definitions.map { "keybind=" + $0 }.joined(separator: "\n"))
    }

    @Test func resolutionMissingTableStillConsumesUnlessPerformable() throws {
        var keys = BindingSequence(settings("""
        keybind=a=activate_key_table:missing
        keybind=performable:b=activate_key_table:missing
        keybind=unconsumed:c=activate_key_table:missing
        """))
        for input in [a, b, c] {
            guard case .leaf(let leaf) = keys.lookup(input) else {
                Issue.record("Expected a local binding")
                return
            }
            let name = try #require(leaf.actions.first?.parameter)
            let allowed = keys.activateTable(name)
            #expect(!allowed)
            let expected: BindingResolution.Effect = input == a ? .consumed : .proceed
            let result = try keys.resolve(input, results: [allowed ? .performed : .unavailable])
            #expect(result == BindingResolution(expected, performed: false))
            #expect(try keys.resolve(release(input)) == BindingResolution(expected))
        }
    }

    @Test func resolutionChainsAggregateEveryReportedResultAndPreserveUnconsumed() throws {
        for flags in ["performable:", "unconsumed:performable:", "unconsumed:", ""] {
            let config = shortcuts("\(flags)a=new_tab", "chain=previous_tab", "chain=next_tab")
            for success in [0, 1, 2, nil] {
                var keys = BindingSequence(config)
                var results: [BindingResolution.Result] = [.failed, .unavailable, .failed]
                if let success { results[success] = .performed }
                let consumes = !flags.contains("unconsumed") && (success != nil || flags.isEmpty)
                let effect: BindingResolution.Effect = consumes ? .consumed : .proceed
                #expect(try keys.resolve(a, results: results) == BindingResolution(effect, performed: success != nil))
                #expect(try keys.resolve(release(a)) == BindingResolution(effect))
            }
        }
    }

    @Test func resolutionClosingAndIgnoreClassifyTheWholePerformedChain() throws {
        var keys = BindingSequence(settings("""
        keybind=unconsumed:a=ignore
        keybind=chain=close_tab:other
        keybind=b=new_tab
        keybind=chain=ignore
        keybind=performable:c=close_window
        """))
        #expect(try keys.resolve(b, results: [.failed, .performed]) == BindingResolution(.ignored, performed: true))
        #expect(try keys.resolve(release(b)) == BindingResolution(.proceed))
        #expect(try keys.resolve(c, results: [.unavailable]) == BindingResolution(.proceed, performed: false))
        #expect(try keys.resolve(a, results: [.performed, .unavailable]) == BindingResolution(.closed, performed: true))
    }

    @Test func resolutionReleaseUsesMappedPhysicalIdentityAndKeepsRepeatedReleases() throws {
        var keys = BindingSequence(settings("key-remap=ctrl=super\nkey-remap=super=alt\nkeybind=super+a=new_tab"))
        let press = KeyInput(key: GHOSTTY_KEY_A, mods: ctrl, consumedMods: ctrl, text: "a", unshifted: 97)
        #expect(try keys.resolve(press, results: [.performed]) == BindingResolution(.consumed, performed: true))
        var up = release(press)
        up.mods |= UInt16(GHOSTTY_MODS_CTRL_SIDE | GHOSTTY_MODS_CAPS_LOCK | GHOSTTY_MODS_NUM_LOCK)
        up.consumedMods = 0
        up.text = "A"
        #expect(keys.lookup(up) == nil)
        #expect(try keys.resolve(up) == BindingResolution(.consumed))
        for change in [0, 1, 2] {
            var different = up
            switch change {
            case 0: different.key = GHOSTTY_KEY_B
            case 1: different.unshifted = 65
            default: different.mods = 0
            }
            #expect(try keys.resolve(different) == BindingResolution(.proceed))
        }
        #expect(try keys.resolve(up) == BindingResolution(.consumed))
    }

    @Test func resolutionOnlyLeafSelectionReplacesPriorReleaseMemory() throws {
        var keys = BindingSequence(settings("""
        keybind=a=new_tab
        keybind=b>c=reset
        keybind=performable:c=previous_tab
        """))
        _ = try keys.resolve(a, results: [.performed])
        #expect(try keys.resolve(b) == BindingResolution(.consumed, prefix: .extend))
        #expect(try keys.resolve(release(b)) == BindingResolution(.proceed))
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        #expect(keys.isActive)
        #expect(try keys.resolve(b) == BindingResolution(.proceed, prefix: .flush))
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        #expect(try keys.resolve(c, results: [.failed]) == BindingResolution(.proceed, performed: false))
        #expect(try keys.resolve(release(a)) == BindingResolution(.proceed))
        _ = try keys.resolve(a, results: [.performed])
        _ = try keys.resolve(b)
        #expect(try keys.resolve(c, results: [.performed]) == BindingResolution(.consumed, performed: true, prefix: .drop))
        #expect(try keys.resolve(release(a)) == BindingResolution(.proceed))
        #expect(try keys.resolve(release(c)) == BindingResolution(.consumed))
    }

    @Test func resolutionSequenceDispositionSeparatesActionSuccessFromConsumption() throws {
        let cases: [(String, [BindingResolution.Result], BindingResolution)] = [
            ("performable:a>b=previous_tab", [.failed], .init(.proceed, performed: false, prefix: .flush)),
            ("a>b=previous_tab", [.unavailable], .init(.consumed, performed: false, prefix: .drop)),
            ("unconsumed:a>b=new_tab", [.performed], .init(.proceed, performed: true, prefix: .flush)),
            ("a>b=end_key_sequence", [.performed], .init(.consumed, performed: true, prefix: .flush)),
            ("a>b=ignore", [.performed], .init(.ignored, performed: true, prefix: .drop)),
            ("a>b=previous_tab\nkeybind=chain=ignore", [.failed, .performed], .init(.ignored, performed: true, prefix: .drop)),
        ]
        for (binding, results, expected) in cases {
            var keys = BindingSequence(shortcuts(binding, "catch_all=ignore"))
            _ = try keys.resolve(a)
            #expect(try keys.resolve(b, results: results) == expected)
            #expect(!keys.isActive)
            let up: BindingResolution.Effect = expected.effect == .consumed ? .consumed : .proceed
            #expect(try keys.resolve(release(b)) == BindingResolution(up))
        }
    }

    @Test func resolutionRepeatReloadAndValueCopiesKeepIndependentReleaseSlots() throws {
        var keys = BindingSequence(settings("keybind=performable:a=previous_tab\nkeybind=b>c=ignore"))
        var repeated = a
        repeated.action = .repeatPress
        _ = try keys.resolve(repeated, results: [.performed])
        var copy = keys
        _ = try keys.resolve(b)
        keys.reload(settings("keybind=c=reset"))
        #expect(!keys.isActive)
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        _ = try copy.resolve(repeated, results: [.unavailable])
        #expect(try copy.resolve(release(a)) == BindingResolution(.proceed))
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
    }

    @Test func resolutionRejectsIncompleteReportsBeforeSpendingPrefixOrOneShot() throws {
        var keys = BindingSequence(settings("keybind=nav/a>b=new_tab\nkeybind=chain=next_tab\nkeybind=nav/c=reset"))
        #expect(keys.activateTable(Array("nav".utf8), once: true) == true)
        #expect(throws: BindingResolution.Error.resultCount) { try keys.resolve(a, results: [.failed]) }
        #expect(!keys.isActive)
        #expect(try keys.resolve(a) == BindingResolution(.consumed, prefix: .extend))
        #expect(throws: BindingResolution.Error.resultCount) { try keys.resolve(b, results: [.performed]) }
        #expect(throws: BindingResolution.Error.resultCount) {
            try keys.resolve(b, results: [.performed, .failed, .unavailable])
        }
        #expect(keys.isActive)
        #expect(try keys.resolve(b, results: [.failed, .performed]) ==
            BindingResolution(.consumed, performed: true, prefix: .drop))
        #expect(try keys.resolve(c) == BindingResolution(.proceed))
    }

    @Test func resolutionOutOfScopeAndUnexpectedReportsLeaveTheCursorUnchanged() throws {
        var keys = BindingSequence(settings("keybind=a=new_tab\nkeybind=all:b=new_tab\nkeybind=c=ignore"))
        _ = try keys.resolve(a, results: [.performed])
        #expect(throws: BindingResolution.Error.nonlocalBinding) { try keys.resolve(b, results: [.performed]) }
        #expect(throws: BindingResolution.Error.resultCount) { try keys.resolve(release(a), results: [.failed]) }
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        guard case .leaf = keys.lookup(c) else {
            Issue.record("Expected an ignore leaf")
            return
        }
        #expect(try keys.resolve(release(a)) == BindingResolution(.consumed))
        #expect(try keys.resolve(c, results: [.performed]) == BindingResolution(.ignored, performed: true))
        #expect(try keys.resolve(release(a)) == BindingResolution(.proceed))
    }
}
