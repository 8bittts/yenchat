import GhosttyVt
import Testing
@testable import YenVT

struct BindingDeclarationTests {
    @Test func outerBindingKeepsEqualsAndPlusKeysSeparateFromPayloadPunctuation() throws {
        let payload = "=+ctrl:=>/a,b\\n +>\u{301}"
        for spelling in ["=", "ctrl+=", "=+ctrl", "+", "ctrl++", "ctrl+/", ":"] {
            let input = try BindingDeclaration(spelling + "=text:" + payload)
            guard case .triggers(let keys) = input.target else {
                Issue.record("Expected a trigger for \(spelling)")
                continue
            }
            #expect(keys.map(\.spelling) == [spelling])
            let expected = try BindingTrigger.parse(spelling)
            #expect(keys.first?.trigger == expected.trigger)
            #expect(input.flags.isEmpty)
            #expect(input.action.name == "text")
            #expect(input.action.parameter == Array(payload.utf8))
            #expect(input.action.raw == Array(("text:" + payload).utf8))
            var table = BindingTable()
            try table.apply(input)
            #expect(table.entries.count == 1)
        }
    }

    @Test func outerBindingPreservesEachSequenceSpellingAndTheOriginalFlagSet() throws {
        let rule = try BindingDeclaration("performable:unconsumed:physical:zero>⌘+opt>control+ẞ=esc:[1;2A")
        guard case .triggers(let keys) = rule.target else {
            Issue.record("Expected a sequence")
            return
        }
        #expect(keys.map(\.spelling) == ["physical:zero", "⌘+opt", "control+ẞ"])
        #expect(keys.map(\.trigger) == [
            .physical(GHOSTTY_KEY_DIGIT_0, mods: 0),
            .unicode("⌘", mods: UInt16(GHOSTTY_MODS_ALT)),
            .unicode("ß", mods: UInt16(GHOSTTY_MODS_CTRL))
        ])
        #expect(rule.flags == [.performable, .unconsumed])
        #expect(rule.action.parameter == Array("[1;2A".utf8))
        let single = try BindingDeclaration("unconsumed:global:performable:all:catch_all=ignore")
        #expect(single.flags == [.global, .all, .performable, .unconsumed])
        #expect(single.action.parameter == nil)
        #expect(try BindingDeclaration("global:a=ignore").flags == [.global])
    }

    @Test func outerBindingDistinguishesEmptyMissingAndArbitraryParameterBytes() throws {
        let empty = try BindingDeclaration("a=text:")
        #expect(empty.action.parameter == [])
        #expect(try BindingDeclaration("a=reset").action.parameter == nil)
        let bytes: [UInt8] = [0xff, 0, 0x3a, 0x3e, 0x3d, 0x2b, 0xc0, 0x80]
        let action = try BindingDeclaration(bytes: Array("a=set_tab_title:".utf8) + bytes).action
        #expect(action.parameter == bytes)
        #expect(action.raw == Array("set_tab_title:".utf8) + bytes)
        #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
            try BindingDeclaration(bytes: [0xff] + Array("=ignore".utf8))
        }
        #expect(throws: BindingDeclaration.ParseError.invalidAction) {
            try BindingDeclaration(bytes: Array("a=".utf8) + [0xff])
        }
    }

    @Test func outerBindingRejectsDuplicateFlagsModifiersAndMalformedSequences() {
        for text in [
            "", "a", "=ignore", "a=", "a=:x", "ctrl+control+a=ignore", "a>cmd+super+b=ignore",
            "all:all:a=ignore", "global:all:global:a=ignore", "unconsumed:unconsumed:a=ignore",
            "performable:performable:a=ignore", "consumed:a=ignore", "GLOBAL:a=ignore",
            "all:a>b=ignore", "global:a>b=ignore", ">a=ignore", "a>=ignore", "a>>b=ignore",
            "a>chain=ignore", "a>all:b=ignore", "ctrl+>=ignore", "all:chain=ignore", "performable:chain=ignore",
            "a=ignore:", "a=unbind:x", "a=text", "a=goto_tab", "a=resize_split"
        ] {
            #expect(throws: BindingDeclaration.ParseError.invalidFormat, "\(text)") {
                try BindingDeclaration(text)
            }
        }
        for text in ["a=missing_action", "a=cursor_key", "a=cursor_key:left", "a=Ignore", "a=ignore=next_tab"] {
            #expect(throws: BindingDeclaration.ParseError.invalidAction, "\(text)") {
                try BindingDeclaration(text)
            }
        }
    }

    @Test func outerBindingValidatesTypedValuesAndKeepsTheirOriginalBytes() throws {
        var table = BindingTable()
        for raw in ["goto_tab:009", "resize_split:left,12", "new_split:down", "write_screen_file:copy,vt"] {
            let input = try BindingDeclaration("a=" + raw)
            #expect(input.action.raw == Array(raw.utf8))
            #expect(throws: Never.self) { try table.apply(input) }
        }
        for raw in ["new_split:sideways", "set_font_size:bad", "goto_tab:"] {
            #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
                try BindingDeclaration("a=" + raw)
            }
        }
        for raw in ["copy_to_clipboard", "new_split", "open_config", "close_tab"] {
            let input = try BindingDeclaration("a=" + raw)
            #expect(input.action.name == raw)
            #expect(input.action.parameter == nil)
            try table.apply(input)
            #expect(table.entries.count == 1)
        }
    }

    @Test func outerBindingChainsCarryOnlyTheActionUntilApplied() throws {
        let chain = try BindingDeclaration("chain=text:=>a:b+ctrl")
        guard case .chain = chain.target else {
            Issue.record("Expected an action chain")
            return
        }
        #expect(chain.flags.isEmpty)
        #expect(chain.action.raw == Array("text:=>a:b+ctrl".utf8))
        #expect(try BindingDeclaration("chain=unbind").action.name == "unbind")
    }
}
