import GhosttyVt
import Testing
@testable import YenVT

struct BindingTableTests {
    private func leaf(_ entry: BindingTable.Entry?) throws -> BindingTable.Leaf {
        let value = try #require(entry)
        guard case .leaf(let leaf) = value else {
            throw BindingTable.ApplyError.invalidFormat
        }
        return leaf
    }

    @Test func outerBindingSameKeyReplacementResetsFlagsChainAndDisplaySpelling() throws {
        var table = BindingTable()
        let event = KeyInput(key: GHOSTTY_KEY_S, mods: UInt16(GHOSTTY_MODS_CTRL), text: "ß")
        try table.apply(BindingDeclaration("unconsumed:performable:control+ẞ=ignore"))
        try table.apply(BindingDeclaration("chain=text:+=:>"))
        let original = try leaf(event.binding(in: table.entries))
        #expect(original.flags == [.unconsumed, .performable])
        #expect(original.actions.map(\.name) == ["ignore", "text"])
        #expect(original.actions.last?.parameter == Array("+=:>".utf8))

        try table.apply(BindingDeclaration("ß+ctrl=reset"))
        let replacement = try leaf(event.binding(in: table.entries))
        #expect(table.entries.count == 1)
        #expect(replacement.triggers.map(\.spelling) == ["ß+ctrl"])
        #expect(replacement.flags.isEmpty)
        #expect(replacement.actions.map(\.name) == ["reset"])
        try table.apply(BindingDeclaration("global:ctrl+ẞ=unbind"))
        #expect(event.binding(in: table.entries) == nil)
        #expect(throws: BindingTable.ApplyError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=ignore"))
        }
    }

    @Test func outerBindingRejectsInvalidEditsBeforeChangingTheChainParent() throws {
        var table = BindingTable()
        #expect(throws: BindingTable.ApplyError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=text:hello"))
        }
        try table.apply(BindingDeclaration("a=new_window"))
        #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
            try table.apply(BindingDeclaration("a>b>ctrl+control+c=ignore"))
        }
        #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
            try table.apply(BindingDeclaration("a=goto_tab:-1"))
        }
        #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=goto_tab:bad"))
        }
        #expect(throws: BindingTable.ApplyError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=unbind"))
        }
        try table.apply(BindingDeclaration("chain=new_tab"))
        try table.apply(BindingDeclaration("chain=close_surface"))
        let result = try leaf(KeyInput(key: GHOSTTY_KEY_Q, text: "A").binding(in: table.entries))
        #expect(result.actions.map(\.name) == ["new_window", "new_tab", "close_surface"])
        try table.apply(BindingDeclaration("a=goto_tab:009"))
        let valid = try leaf(table.entries[.unicode("a", mods: 0)])
        #expect(valid.actions.map(\.raw) == [Array("goto_tab:009".utf8)])
    }

    @Test func outerBindingLeaderReplacementAndUnbindRespectSiblings() throws {
        var table = BindingTable()
        let key = BindingTrigger.unicode("a", mods: 0)
        try table.apply(BindingDeclaration("a=new_tab"))
        try table.apply(BindingDeclaration("a>b=unbind"))
        #expect(try leaf(table.entries[key]).actions.first?.name == "new_tab")
        try table.apply(BindingDeclaration("a>b=ignore"))
        try table.apply(BindingDeclaration("unconsumed:A>c=text:next"))
        try table.apply(BindingDeclaration("chain=reset"))
        try table.apply(BindingDeclaration("a>B=unbind"))
        guard case .leader(let children) = table.entries[key] else {
            Issue.record("Expected a leader with one sibling")
            return
        }
        #expect(children.count == 1)
        let sibling = try leaf(children[.unicode("c", mods: 0)])
        #expect(sibling.triggers.map(\.spelling) == ["A", "c"])
        #expect(sibling.flags == [.unconsumed])
        #expect(sibling.actions.map(\.name) == ["text", "reset"])
        try table.apply(BindingDeclaration("a>c=unbind"))
        #expect(table.entries.isEmpty)

        try table.apply(BindingDeclaration("a>b>c=ignore"))
        try table.apply(BindingDeclaration("a=reset"))
        #expect(try leaf(table.entries[key]).actions.map(\.name) == ["reset"])
        try table.apply(BindingDeclaration("a>b=ignore"))
        try table.apply(BindingDeclaration("a=unbind"))
        #expect(table.entries.isEmpty)
    }
}

extension BindingTableTests {
    @Test func outerBindingMissingUnbindKeepsTheDirectParentOnly() throws {
        var table = BindingTable()
        let a = BindingTrigger.unicode("a", mods: 0)
        try table.apply(BindingDeclaration("a=ignore"))
        try table.apply(BindingDeclaration("a>b=unbind"))
        #expect(try leaf(table.entries[a]).actions.map(\.name) == ["ignore"])
        try table.apply(BindingDeclaration("a>b>c=unbind"))
        guard case .leader(let children) = table.entries[a] else {
            Issue.record("The pin installs the outer leader before discarding the missing direct parent")
            return
        }
        #expect(children.isEmpty)
        #expect(throws: BindingTable.ApplyError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=new_tab"))
        }
    }

    @Test func unbindingAMissingKeyLeavesTheParentChainIntact() throws {
        var table = BindingTable()
        for input in ["a>b=ignore", "chain=reset", "a>b>c=unbind"] {
            try table.apply(BindingDeclaration(input))
        }
        guard case .leader(let children) = table.entries[.unicode("a", mods: 0)] else {
            Issue.record("The sequence lost its first key")
            return
        }
        let parent = try leaf(children[.unicode("b", mods: 0)])
        #expect(parent.actions.map(\.name) == ["ignore", "reset"])
        #expect(throws: BindingTable.ApplyError.invalidFormat) {
            try table.apply(BindingDeclaration("chain=new_tab"))
        }
    }
}

extension BindingTableTests {
    @Test func longChainsKeepTheirOrderAndLeaveEarlierCopiesAlone() throws {
        var table = BindingTable()
        let key = BindingTrigger.unicode("a", mods: 0)
        try table.apply(BindingDeclaration("a=ignore"))
        let saved = table
        let count = 1024
        for index in 0..<count {
            try table.apply(BindingDeclaration("chain=text:\(index)"))
        }
        let snapshot = table.entries
        try table.apply(BindingDeclaration("chain=reset"))
        try table.apply(BindingDeclaration("b=new_tab"))
        #expect(try leaf(saved.entries[key]).actions.map(\.name) == ["ignore"])
        let first = try leaf(snapshot[key]).actions
        #expect(first.count == count + 1)
        #expect(first.dropFirst().map(\.parameter) == (0..<count).map { Array(String($0).utf8) })
        let committed = try leaf(table.entries[key]).actions
        #expect(committed.count == count + 2)
        #expect(committed.last?.name == "reset")
    }
}
