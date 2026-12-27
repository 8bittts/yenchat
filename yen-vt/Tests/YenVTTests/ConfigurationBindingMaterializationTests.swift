import GhosttyVt
import Testing
@testable import YenVT

struct ConfigurationBindingMaterializationTests {
    private func actions(_ bindings: ConfigurationBindings, in name: String? = nil) -> [String]? {
        let prefix = KeyInput(key: GHOSTTY_KEY_A, text: "a")
        let suffix = KeyInput(key: GHOSTTY_KEY_B, text: "b")
        guard case .leader(let children) = bindings.binding(for: prefix, in: name),
              case .leaf(let leaf) = suffix.binding(in: children) else { return nil }
        return leaf.actions.map(\.name)
    }

    @Test func configurationCopiesContinueIndependentRootAndNamedChainsAfterRejectedFiles() {
        let original = ConfigurationBindings(ConfigurationFile("""
        keybind=clear
        keybind=a>b=ignore
        keybind=chain=new_tab
        keybind=nav/a>b=reset
        keybind=chain=new_window
        """, source: "base"))
        var named = original
        var root = original
        named.apply(ConfigurationFile("keybind=a=no_such_action\nkeybind=chain=unbind", source: "invalid"))
        root.apply(ConfigurationFile("keybind=nav/\nkeybind=nav/chain=reset", source: "reset"))
        #expect(actions(named, in: "nav") == ["reset", "new_window"])
        #expect(actions(root) == ["ignore", "new_tab"])
        named.apply(ConfigurationFile(Fixture.chainedBinding("close_window"), source: "named"))
        root.apply(ConfigurationFile(Fixture.chainedBinding("close_surface"), source: "root"))
        #expect(actions(named, in: "nav") == ["reset", "new_window", "close_window"])
        #expect(actions(named) == ["ignore", "new_tab"])
        #expect(actions(root) == ["ignore", "new_tab", "close_surface"])
        #expect(root.table(named: "nav")?.entries.isEmpty == true)
        #expect(actions(original) == ["ignore", "new_tab"])
        #expect(actions(original, in: "nav") == ["reset", "new_window"])
        #expect(original.diagnostics.isEmpty)
        #expect(named.diagnostics.map(\.issue) == [.invalidAction, .invalidFormat])
        #expect(root.diagnostics.map(\.issue) == [.invalidFormat])
    }
}
