import GhosttyVt
import Testing
@testable import YenVT

struct BindingActionParameterTests {
    private func check(_ valid: [String], rejecting invalid: [String]) throws {
        var table = BindingTable()
        for raw in invalid {
            #expect(throws: BindingDeclaration.ParseError.invalidFormat, "\(raw)") {
                try BindingDeclaration("a=" + raw)
            }
        }
        for raw in valid {
            let input = try BindingDeclaration("a=" + raw)
            try table.apply(input)
            let event = KeyInput(key: GHOSTTY_KEY_A, text: "A")
            guard case .leaf(let leaf) = event.binding(in: table.entries) else {
                Issue.record("Expected a binding for \(raw)")
                continue
            }
            #expect(leaf.actions.count == 1)
            #expect(leaf.actions.first?.raw == Array(raw.utf8))
        }
    }

    @Test func bindingActionEnumsRespectExactNamesAliasesAndDefaults() throws {
        try check([
            "copy_to_clipboard:plain", "copy_to_clipboard:mixed", "new_split:auto", "new_split:down",
            "goto_split:top", "goto_split:bottom", "goto_split:previous", "goto_window:next",
            "navigate_search:previous", "adjust_selection:beginning_of_line", "inspector:show",
            "open_config:new_window", "set_window_theme:config", "close_tab:other", "crash:io"
        ], rejecting: [
            "copy_to_clipboard:", "copy_to_clipboard:Plain", "new_split:top", "goto_split:auto",
            "goto_window:right", "navigate_search:prev", "adjust_selection:beginning", "inspector:open",
            "open_config:default", "set_window_theme:auto", "close_tab:left", "crash:renderer", "crash: io"
        ])
    }

    @Test func bindingActionIntegerWidthsFollowTheMacEngine() throws {
        try check([
            "goto_tab:009", "scroll_to_row:18446744073709551615", "goto_tab:-0", "move_tab:+1__000",
            "move_tab:-9223372036854775808", "move_tab:9223372036854775807",
            "scroll_page_lines:-32_768", "jump_to_prompt:+32767"
        ], rejecting: [
            "goto_tab:-1", "scroll_to_row:18446744073709551616", "move_tab:9223372036854775808",
            "move_tab:-9223372036854775809", "scroll_page_lines:-32769", "jump_to_prompt:32768",
            "goto_tab:0x10", "goto_tab:+_1", "goto_tab:1_", "goto_tab:1.0", "goto_tab: 2", "move_tab:--2"
        ])
    }

    @Test func bindingActionTupleAndScreenFormatsKeepTheirOwnGrammar() throws {
        try check([
            "resize_split:up,0", "resize_split:left,+65_535", "resize_split:down,-0",
            "write_screen_file:open", "write_scrollback_file:copy,vt", "write_selection_file:paste,html"
        ], rejecting: [
            "resize_split:top,1", "resize_split:up,65536", "resize_split:right,-1", "resize_split:left,",
            "resize_split:down, 2", "resize_split:up,2,3", "write_screen_file:copy,",
            "write_selection_file:paste,mixed", "write_scrollback_file:open,plain,vt", "write_screen_file:vt"
        ])
    }

    @Test func bindingActionFloatSyntaxSeparatesDecimalHexAndSpecialValues() throws {
        try check([
            "increase_font_size:+.5", "decrease_font_size:-1.e-2", "scroll_page_fractional:1_0.5_0e1_0",
            "set_font_size:0x1", "set_font_size:-0X1.A_BP+2", "set_font_size:+Infinity",
            "set_font_size:-NaN", "set_font_size:1e999999"
        ], rejecting: [
            "set_font_size:1__0", "set_font_size:1_.0", "set_font_size:1e+_2", "set_font_size:0x1_p0",
            "set_font_size:0x1p1_a", "set_font_size:nan(1)", "set_font_size:1\u{0}2",
            "set_font_size:snan", "set_font_size:-sNaN", "set_font_size:1 ",
            "set_font_size:0x.", "decrease_font_size:+", "scroll_page_fractional:1e"
        ])
    }

    @Test func bindingActionInvalidBytesNeverChangeTheExistingChain() throws {
        var table = BindingTable()
        try table.apply(BindingDeclaration("a=ignore"))
        for prefix in ["a=goto_tab:1", "chain=goto_split:up", "chain=resize_split:up,2", "a=set_font_size:1"] {
            #expect(throws: BindingDeclaration.ParseError.invalidFormat) {
                try table.apply(BindingDeclaration(bytes: Array(prefix.utf8) + [0xff]))
            }
        }
        try table.apply(BindingDeclaration("chain=resize_split:up,2"))
        try table.apply(BindingDeclaration(bytes: Array("chain=text:".utf8) + [0xff, 0]))
        guard case .leaf(let leaf) = table.entries[.unicode("a", mods: 0)] else {
            Issue.record("The parent binding disappeared")
            return
        }
        #expect(leaf.actions.map(\.name) == ["ignore", "resize_split", "text"])
        #expect(leaf.actions.last?.parameter == [0xff, 0])
    }

    @Test func bindingActionLongSequenceReplacesChainsAndUnbindsAtTheSameDepth() throws {
        let spelling = Array(repeating: "ctrl+a", count: 512).joined(separator: ">")
        let event = KeyInput(key: GHOSTTY_KEY_A, mods: UInt16(GHOSTTY_MODS_CTRL), text: "a")
        var table = BindingTable()
        try table.apply(BindingDeclaration(spelling + "=ignore"))
        #expect(throws: Never.self) {
            try table.apply(BindingDeclaration("unconsumed:" + spelling + "=goto_tab:009"))
        }
        #expect(throws: Never.self) { try table.apply(BindingDeclaration("chain=new_split:down")) }
        var entries = table.entries
        for _ in 1..<512 {
            guard case .leader(let next) = event.binding(in: entries) else {
                Issue.record("The sequence ended before the last key")
                return
            }
            entries = next
        }
        guard case .leaf(let leaf) = event.binding(in: entries) else {
            Issue.record("Expected the last key to resolve the chain")
            return
        }
        #expect(leaf.flags == [.unconsumed])
        #expect(leaf.triggers.map(\.spelling).joined(separator: ">") == spelling)
        #expect(leaf.actions.map(\.raw) == [Array("goto_tab:009".utf8), Array("new_split:down".utf8)])
        try table.apply(BindingDeclaration(spelling + "=unbind"))
        #expect(table.entries.isEmpty)
    }
}
