import GhosttyVt
import Testing
@testable import YenVT

struct BindingTableLifetimeTests {
    private let nav = Array("nav".utf8)
    private let edit = Array("edit".utf8)
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c")

    private func settings(_ lines: String) -> ConfigurationBindings {
        let bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\n" + lines, source: "tables"))
        #expect(bindings.diagnostics.isEmpty)
        return bindings
    }

    private enum Outcome: Equatable {
        case match([String]), prefix, unbound, flush, drop
    }

    private func outcome(_ step: BindingSequence.Step) -> Outcome {
        switch step {
        case .match(let leaf): .match(leaf.actions.map(\.name))
        case .prefix: .prefix
        case .unbound: .unbound
        case .invalid(.flush): .flush
        case .invalid(.drop): .drop
        }
    }

    @Test func tableLifetimeRejectsMissingTopDuplicateAndNinthButAllowsReentry() {
        let config = settings("keybind=nav/a=new_tab\nkeybind=edit/a=reset\nkeybind=empty/")
        var keys = BindingSequence(config)
        #expect(keys.activateTable(Array("missing".utf8)) == false)
        #expect(keys.deactivateTable() == false)
        #expect(keys.deactivateAllTables() == false)
        #expect(keys.activateTable(Array("empty".utf8)) == true)
        #expect(outcome(keys.advance(a)) == .unbound)
        #expect(keys.deactivateTable() == true)
        for _ in 0..<4 {
            #expect(keys.activateTable(nav) == true)
            #expect(keys.activateTable(nav, once: true) == false)
            #expect(keys.activateTable(edit) == true)
        }
        #expect(keys.activateTable(nav) == false)
        for _ in 0..<4 {
            #expect(outcome(keys.advance(a)) == .match(["reset"]))
            #expect(keys.deactivateTable() == true)
            #expect(outcome(keys.advance(a)) == .match(["new_tab"]))
            #expect(keys.deactivateTable() == true)
        }
        #expect(keys.deactivateTable() == false)
        var restored = BindingSequence(config, activeTables: [nav, nav, Array("missing".utf8), edit])
        #expect(restored.deactivateTable() == true)
        #expect(outcome(restored.advance(a)) == .match(["new_tab"]))
        #expect(restored.deactivateTable() == true)
        #expect(restored.deactivateTable() == false)
    }

    @Test func tableLifetimeFallsThroughWithoutSpendingEitherOneShot() {
        var keys = BindingSequence(settings("""
        keybind=a=reset
        keybind=nav/b=new_window
        keybind=edit/a=ignore
        keybind=edit/a=unbind
        keybind=edit/c=new_tab
        """))
        #expect(keys.activateTable(nav, once: true) == true)
        #expect(keys.activateTable(edit, once: true) == true)
        #expect(outcome(keys.advance(a)) == .match(["reset"]))
        #expect(outcome(keys.advance(b)) == .match(["new_window"]))
        #expect(outcome(keys.advance(c)) == .match(["new_tab"]))
        #expect(outcome(keys.advance(c)) == .unbound)
        #expect(outcome(keys.advance(b)) == .match(["new_window"]))
        #expect(outcome(keys.advance(b)) == .unbound)
        #expect(keys.deactivateAllTables() == false)
    }

    @Test func tableLifetimePreviewMissAndReleaseKeepOneShotUntilRepeat() {
        var keys = BindingSequence(settings("""
        keybind=a=reset
        keybind=nav/performable:a=new_tab
        keybind=chain=ignore
        """))
        #expect(keys.activateTable(nav, once: true) == true)
        #expect(keys.activateTable(nav) == false)
        for _ in 0..<2 {
            guard case .leaf(let leaf) = keys.lookup(a) else {
                Issue.record("Expected the one-shot leaf")
                return
            }
            #expect(leaf.flags == [.performable])
        }
        #expect(outcome(keys.advance(c)) == .unbound)
        let release = KeyInput(key: GHOSTTY_KEY_A, action: .release, text: "a")
        #expect(keys.lookup(release) == nil)
        #expect(outcome(keys.advance(release)) == .unbound)
        let repeated = KeyInput(key: GHOSTTY_KEY_A, action: .repeatPress, text: "a")
        #expect(outcome(keys.advance(repeated)) == .match(["new_tab", "ignore"]))
        #expect(outcome(keys.advance(repeated)) == .match(["reset"]))
        #expect(keys.deactivateTable() == false)
    }

    @Test func tableLifetimeTopCatchAllConsumesOnceBeforeAnyAction() {
        var keys = BindingSequence(settings("""
        keybind=a=reset
        keybind=nav/catch_all=ignore
        keybind=edit/ctrl+catch_all=new_tab
        """))
        #expect(keys.activateTable(nav, once: true) == true)
        #expect(keys.activateTable(edit, once: true) == true)
        #expect(outcome(keys.advance(a)) == .match(["ignore"]))
        let ctrlA = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_CTRL), text: "a")
        #expect(outcome(keys.advance(ctrlA)) == .match(["new_tab"]))
        #expect(outcome(keys.advance(a)) == .match(["ignore"]))
        #expect(outcome(keys.advance(a)) == .match(["reset"]))
    }

    @Test func tableLifetimeLeaderSpendsOnceAndMissUsesRemainingCatchAll() {
        let fallback = "catch_all"
        var keys = BindingSequence(settings("""
        keybind=\(fallback)=ignore
        keybind=nav/a>b=new_window
        keybind=nav/\(fallback)=reset
        """))
        #expect(keys.activateTable(nav, once: true) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(keys.deactivateTable() == false)
        #expect(outcome(keys.advance(b)) == .match(["new_window"]))
        #expect(keys.activateTable(nav, once: true) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(outcome(keys.advance(c)) == .drop)
        #expect(keys.activateTable(nav) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(outcome(keys.advance(c)) == .flush)
        #expect(outcome(keys.advance(c)) == .match(["reset"]))
    }

    @Test func tableLifetimeStackChangesAndPrefixCancellationAreIndependent() {
        var keys = BindingSequence(settings("keybind=nav/a>b=new_tab\nkeybind=edit/b=reset"))
        #expect(keys.activateTable(nav) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(keys.activateTable(edit, once: true) == true)
        #expect(outcome(keys.advance(b)) == .match(["new_tab"]))
        #expect(outcome(keys.advance(b)) == .match(["reset"]))
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(keys.deactivateTable() == true)
        #expect(outcome(keys.advance(b)) == .match(["new_tab"]))
        #expect(keys.activateTable(nav) == true)
        #expect(keys.activateTable(edit) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(keys.deactivateAllTables() == true)
        #expect(keys.deactivateAllTables() == false)
        #expect(outcome(keys.advance(b)) == .match(["new_tab"]))
        #expect(keys.activateTable(nav) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        keys.cancel()
        #expect(outcome(keys.advance(b)) == .unbound)
        #expect(outcome(keys.advance(a)) == .prefix)
    }

    @Test func sequenceMissUsesNewTableWithoutSpendingItsNextKey() {
        var keys = BindingSequence(settings("""
        keybind=nav/a>b=new_tab
        keybind=edit/b=reset
        keybind=edit/catch_all=ignore
        """))
        #expect(keys.activateTable(nav) == true)
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(keys.activateTable(edit, once: true) == true)
        #expect(outcome(keys.advance(c)) == .drop)
        #expect(outcome(keys.advance(b)) == .match(["reset"]))
        #expect(outcome(keys.advance(a)) == .prefix)
        #expect(outcome(keys.advance(b)) == .match(["new_tab"]))
    }

    @Test func tableLifetimeReloadClearsOnlyOneSurfaceAndLeavesValueCopiesIndependent() {
        let original = settings("keybind=nav/a>b=new_tab\nkeybind=edit/c=ignore")
        var first = BindingSequence(original)
        var second = BindingSequence(original)
        #expect(first.activateTable(nav) == true)
        #expect(first.activateTable(edit, once: true) == true)
        #expect(outcome(second.advance(a)) == .unbound)
        #expect(outcome(first.advance(a)) == .prefix)
        second = first
        first.reload(settings("keybind=b=reset\nkeybind=edit/c=new_window"))
        #expect(!first.isActive)
        #expect(first.deactivateTable() == false)
        #expect(outcome(first.advance(b)) == .match(["reset"]))
        #expect(outcome(first.advance(c)) == .unbound)
        #expect(first.activateTable(edit) == true)
        #expect(outcome(first.advance(c)) == .match(["new_window"]))
        #expect(outcome(second.advance(b)) == .match(["new_tab"]))
        #expect(outcome(second.advance(c)) == .match(["ignore"]))
        #expect(outcome(second.advance(c)) == .unbound)
    }

    @Test func tableLifetimeDistinguishesOpaqueNamesAndRemapsOnceOnFallback() {
        var bytes = Array("keybind=clear\nkey-remap=ctrl=super\nkey-remap=super=alt\nkeybind=empty/\n".utf8)
        let names: [[UInt8]] = [[0xff], [0xfe], Array("é".utf8), Array("e\u{301}".utf8)]
        for (name, action) in zip(names, ["reset", "ignore", "new_tab", "new_window"]) {
            bytes += Array("keybind=".utf8) + name + Array("/super+a=\(action)\n".utf8)
        }
        let bindings = ConfigurationBindings(ConfigurationFile(bytes: bytes, source: "raw"))
        #expect(bindings.diagnostics.isEmpty)
        var keys = BindingSequence(bindings)
        for name in names { #expect(keys.activateTable(name, once: true) == true) }
        let raw = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_CTRL), text: "a")
        #expect(keys.activateTable(Array("empty".utf8)) == true)
        #expect(outcome(keys.advance(raw)) == .match(["new_window"]))
        #expect(keys.deactivateTable() == true)
        for action in ["new_window", "new_tab", "ignore", "reset"] {
            #expect(outcome(keys.advance(raw)) == .match([action]))
        }
        #expect(outcome(keys.advance(raw)) == .unbound)
    }
}
