import GhosttyVt
import Testing
@testable import YenVT

struct BindingSequenceTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a")
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b")
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c")
    private let escape = KeyInput(key: GHOSTTY_KEY_ESCAPE)
    private let ctrl = UInt16(GHOSTTY_MODS_CTRL)

    private func sequence(_ lines: String, activeTables: [[UInt8]] = []) -> BindingSequence {
        let bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\n" + lines, source: "bindings"))
        #expect(bindings.diagnostics.isEmpty)
        return BindingSequence(bindings, activeTables: activeTables)
    }

    private enum Result: Equatable {
        case unbound, prefix, flush, drop, match([String])
    }

    private func result(_ step: BindingSequence.Step) -> Result {
        switch step {
        case .unbound: .unbound
        case .prefix: .prefix
        case .invalid(.flush): .flush
        case .invalid(.drop): .drop
        case .match(let leaf): .match(leaf.actions.map(\.name))
        }
    }

    @Test func sequenceQueriesPreserveOrderedPrefixesAndFinalActionChain() {
        var keys = sequence("""
        keybind=ctrl+a=new_window
        keybind=unconsumed:performable:ctrl+a>ctrl+b>c=new_tab
        keybind=chain=text:a=b>c
        keybind=c=reset
        """)
        let first = KeyInput(key: GHOSTTY_KEY_A, mods: ctrl, text: "\u{1}", unshifted: 97)
        let second = KeyInput(key: GHOSTTY_KEY_B, mods: ctrl, text: "b")
        guard case .leader = keys.lookup(first) else {
            Issue.record("Expected a root prefix")
            return
        }
        #expect(!keys.isActive)
        #expect(result(keys.advance(first)) == .prefix)
        #expect(keys.isActive)
        #expect(keys.lookup(c) == nil)
        guard case .leader = keys.lookup(second) else {
            Issue.record("Expected the second prefix")
            return
        }
        #expect(result(keys.advance(second)) == .prefix)
        guard case .leaf(let preview) = keys.lookup(c) else {
            Issue.record("Expected a final leaf")
            return
        }
        #expect(preview.flags == [.unconsumed, .performable])
        #expect(keys.isActive)
        guard case .match(let leaf) = keys.advance(c) else {
            Issue.record("Expected the sequence leaf")
            return
        }
        #expect(leaf.triggers.map(\.spelling) == ["ctrl+a", "ctrl+b", "c"])
        #expect(leaf.actions.map(\.raw) == [Array("new_tab".utf8), Array("text:a=b>c".utf8)])
        #expect(!keys.isActive)
        #expect(result(keys.advance(c)) == .match(["reset"]))
    }

    @Test func sequenceMissNeverRestartsAtAnotherRootBinding() {
        var keys = sequence("keybind=a>b=ignore\nkeybind=c>a=reset\nkeybind=escape=new_tab")
        #expect(result(keys.advance(b)) == .unbound)
        #expect(result(keys.advance(a)) == .prefix)
        #expect(result(keys.advance(c)) == .flush)
        #expect(!keys.isActive)
        #expect(result(keys.advance(c)) == .prefix)
        #expect(result(keys.advance(escape)) == .flush)
        #expect(result(keys.advance(escape)) == .match(["new_tab"]))
    }

    @Test func sequenceRepeatsAdvanceButReleasesAndUnmatchedModifiersWait() {
        var keys = sequence("keybind=a>a=reset\nkeybind=a>shift_left=new_tab")
        let repeated = KeyInput(key: GHOSTTY_KEY_A, action: .repeatPress, text: "a")
        #expect(result(keys.advance(repeated)) == .prefix)
        #expect(result(keys.advance(KeyInput(key: GHOSTTY_KEY_A, action: .release, text: "a"))) == .unbound)
        for key in [GHOSTTY_KEY_SHIFT_LEFT, GHOSTTY_KEY_SHIFT_RIGHT, GHOSTTY_KEY_CONTROL_LEFT,
                    GHOSTTY_KEY_CONTROL_RIGHT, GHOSTTY_KEY_ALT_LEFT, GHOSTTY_KEY_ALT_RIGHT,
                    GHOSTTY_KEY_META_LEFT, GHOSTTY_KEY_META_RIGHT] {
            #expect(result(keys.advance(KeyInput(key: key, mods: ctrl))) == .unbound)
            #expect(keys.isActive)
        }
        #expect(result(keys.advance(repeated)) == .match(["reset"]))
        #expect(result(keys.advance(a)) == .prefix)
        #expect(result(keys.advance(KeyInput(key: GHOSTTY_KEY_SHIFT_LEFT))) == .match(["new_tab"]))
        for key in [GHOSTTY_KEY_CAPS_LOCK, GHOSTTY_KEY_NUM_LOCK, GHOSTTY_KEY_SCROLL_LOCK, GHOSTTY_KEY_FN] {
            #expect(result(keys.advance(a)) == .prefix)
            #expect(result(keys.advance(KeyInput(key: key))) == .flush)
        }
        var other = sequence("keybind=a>b=ignore")
        #expect(result(other.advance(a)) == .prefix)
        #expect(result(other.advance(repeated)) == .flush)
    }

    @Test func sequenceMissConsultsOnlyFirstUnmodifiedOuterCatchAll() {
        let raw = KeyInput(key: GHOSTTY_KEY_C, mods: ctrl, text: "c")
        let active = [Array("outer".utf8), Array("inner".utf8)]
        let common = "keybind=a>b=reset\n"
        let ignored = "catch_all=ignore"
        for (lines, expected) in [
            ("keybind=\(ignored)", Result.drop),
            ("keybind=catch_all=new_tab\nkeybind=chain=ignore", .drop),
            ("keybind=ctrl+\(ignored)", .flush),
            ("keybind=outer/a>b=reset\nkeybind=outer/\(ignored)", .drop),
            ("keybind=\(ignored)\nkeybind=inner/a>b=reset\nkeybind=inner/catch_all=new_tab", .flush),
            ("keybind=\(ignored)\nkeybind=inner/a>b=reset\nkeybind=inner/catch_all>b=ignore", .flush),
        ] {
            var keys = sequence(common + lines, activeTables: active)
            #expect(result(keys.advance(a)) == .prefix)
            #expect(keys.lookup(raw) == nil)
            #expect(result(keys.advance(raw)) == expected)
            #expect(!keys.isActive)
        }
        var child = sequence("keybind=a>catch_all=new_tab\nkeybind=\(ignored)")
        #expect(result(child.advance(a)) == .prefix)
        #expect(result(child.advance(KeyInput(key: GHOSTTY_KEY_META_RIGHT))) == .match(["new_tab"]))
    }

    @Test func sequenceExplicitCancellationCopiesAndReloadAreIndependent() {
        var bindings = ConfigurationBindings(ConfigurationFile("keybind=clear\nkeybind=a>escape=end_key_sequence",
                                                               source: "original"))
        var keys = BindingSequence(bindings)
        #expect(result(keys.advance(a)) == .prefix)
        var copy = keys
        keys.cancel()
        keys.cancel()
        #expect(!keys.isActive)
        #expect(result(keys.advance(escape)) == .unbound)
        bindings.apply(ConfigurationFile("keybind=a=reset", source: "replacement"))
        keys = BindingSequence(bindings)
        #expect(result(keys.advance(a)) == .match(["reset"]))
        #expect(result(copy.advance(escape)) == .match(["end_key_sequence"]))
        #expect(!copy.isActive)
        var plain = sequence("keybind=a>b=ignore")
        #expect(result(plain.advance(a)) == .prefix)
        #expect(result(plain.advance(escape)) == .flush)
    }

    @Test func sequenceUnbindPrunesFinalChildButKeepsOtherBranches() {
        var keys = sequence("keybind=a>b=reset\nkeybind=a>c=ignore\nkeybind=a>b=unbind")
        #expect(result(keys.advance(a)) == .prefix)
        #expect(result(keys.advance(b)) == .flush)
        #expect(result(keys.advance(a)) == .prefix)
        #expect(result(keys.advance(c)) == .match(["ignore"]))
        var pruned = sequence("keybind=a>b=reset\nkeybind=a>b=unbind")
        #expect(result(pruned.advance(a)) == .unbound)
        #expect(!pruned.isActive)
    }

    @Test func sequenceUnbindOfMissingDeepPathKeepsOnlyTheOuterLeader() {
        var shallow = sequence("keybind=a>b=unbind")
        #expect(result(shallow.advance(a)) == .unbound)
        var deeper = sequence("keybind=a>b>c=unbind")
        #expect(result(deeper.advance(a)) == .prefix)
        #expect(deeper.isActive)
        #expect(result(deeper.advance(b)) == .flush)
        #expect(result(deeper.advance(c)) == .unbound)
    }

    @Test func sequenceRemapsEachRawStrokeOnceWithinTheSelectedOpaqueTable() {
        var bytes = Array("keybind=clear\nkey-remap=ctrl=super\nkey-remap=super=alt\n".utf8)
        for (name, action) in [(UInt8(0xff), "new_window"), (0xfe, "reset")] {
            bytes += Array("keybind=".utf8) + [name] + Array("/super+a>super+b=\(action)\n".utf8)
        }
        let bindings = ConfigurationBindings(ConfigurationFile(bytes: bytes, source: "tables"))
        #expect(bindings.diagnostics.isEmpty)
        var keys = BindingSequence(bindings, activeTables: [[0xfe], [0xff]])
        let first = KeyInput(key: GHOSTTY_KEY_A, mods: ctrl, text: "a")
        let second = KeyInput(key: GHOSTTY_KEY_B, mods: ctrl, text: "b")
        #expect(result(keys.advance(first)) == .prefix)
        #expect(result(keys.advance(second)) == .match(["new_window"]))
        #expect(result(keys.advance(first)) == .prefix)
        #expect(result(keys.advance(b)) == .flush)
        #expect(second.mods == ctrl)
    }

    @Test func sequenceLongOrderedPathTraversesOneStrokeAtATime() {
        let path = Array(repeating: "a>b>", count: 64).joined() + "c"
        var keys = sequence("keybind=\(path)=new_tab")
        for _ in 0..<64 {
            #expect(result(keys.advance(a)) == .prefix)
            #expect(result(keys.advance(b)) == .prefix)
        }
        #expect(result(keys.advance(c)) == .match(["new_tab"]))
        #expect(!keys.isActive)
    }
}

struct BindingSequence: Sendable {
    enum Invalid: Sendable { case flush, drop }

    enum Step: Sendable {
        case unbound, prefix, match(BindingTable.Leaf), invalid(Invalid)
    }

    private let bindings: ConfigurationBindings
    private let activeTables: [[UInt8]]

    init(_ bindings: ConfigurationBindings, activeTables: [[UInt8]] = []) {
        self.bindings = bindings
        self.activeTables = activeTables
    }

    var isActive: Bool { false }

    func lookup(_ event: KeyInput) -> BindingTable.Entry? {
        for name in activeTables.reversed() {
            if let entry = bindings.binding(for: event, in: name) { return entry }
        }
        return bindings.binding(for: event)
    }

    mutating func advance(_ event: KeyInput) -> Step {
        switch lookup(event) {
        case .leader: .prefix
        case .leaf(let leaf): .match(leaf)
        case nil: .unbound
        }
    }

    mutating func cancel() {}

    mutating func activateTable(_ name: [UInt8], once: Bool = false) -> Bool { false }
    mutating func deactivateTable() -> Bool { false }
    mutating func deactivateAllTables() -> Bool { false }
    mutating func reload(_ bindings: ConfigurationBindings) {}
}
