import Testing
@testable import YenVT

struct ConfigurationFileTests {
    private let source = "fixture/config.yen"
    private let us = "com.apple.keylayout.US"

    @Test func settingsRemapKeepsUnbindBeforeReplacement() {
        let text = """
        # keyboard hand edits

          keybind = global:ctrl+backquote=toggle_visual_bell\u{20}\u{20}
        keybind = ctrl+x=do_the_thing
        keybind = super+d=unbind
        keybind = super+y=new_split:right
        """
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(\.key) == Array(repeating: "keybind", count: 4))
        #expect(file.entries.map(\.value) == [
            "global:ctrl+backquote=toggle_visual_bell", "ctrl+x=do_the_thing",
            "super+d=unbind", "super+y=new_split:right"
        ])
        #expect(file.entries.map(\.origin.line) == [3, 4, 5, 6])
        #expect(file.entries.allSatisfy { $0.origin.source == source })
    }

    @Test func pinnedLineIteratorPreservesBareKeysAndQuotedWhitespace() {
        let text = "\u{feff}A\r\nB = 42\r\nC\r\n\r\n"
            + "# A comment\r\nD\r\n\r\n  # An indented comment\r\n  E\r\n\r\n"
            + "# A quoted string with whitespace\r\nF=\t\"value \"  "
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(\.key) == ["A", "B", "C", "D", "E", "F"])
        #expect(file.entries.map(\.value) == [nil, "42", nil, nil, nil, "value "])
        #expect(file.entries.map(\.origin.line) == [1, 2, 3, 6, 9, 12])
    }

    @Test func diagnosticsRetainOriginAndContinueAfterInvalidAssignments() {
        let text = "\u{feff}\tmacos-option-as-alt \t= \"left\"\r\n# skip\r\n\r\n"
            + "macos-option-as-alt\r\nmacos-option-as-alt = true # text\r\n"
            + "macos-option-as-alt = \"right\"\r\nmacos-option-as-alt = \" false \""
        let file = ConfigurationFile(text, source: source)
        #expect(file.optionAsAlt.resolved(layoutID: us) == .right)
        #expect(file.diagnostics.map(\.origin.line) == [4, 5, 7])
        #expect(file.diagnostics.allSatisfy { $0.origin.source == source })
        #expect(file.diagnostics.map(\.issue) == [
            .optionAsAlt(.valueRequired), .optionAsAlt(.invalidValue("true # text")),
            .optionAsAlt(.invalidValue(" false "))
        ])
    }

    @Test func emptyAssignmentsResetExplicitFalseToLayoutDefault() {
        let start = "macos-option-as-alt = false\n"
        let explicit = ConfigurationFile(start, source: source)
        #expect(explicit.optionAsAlt.resolved(layoutID: us) == .none)
        for reset in ["", "\"\""] {
            let file = ConfigurationFile(start + "macos-option-as-alt = \t" + reset, source: source)
            #expect(file.optionAsAlt.resolved(layoutID: us) == .both)
            #expect(file.optionAsAlt.resolved(layoutID: nil) == .none)
            #expect(file.diagnostics.isEmpty)
        }
    }

    @Test func onlyLFEndsCommentsAndOnlyASCIIHorizontalSpacesTrimFields() {
        let text = "# keep\rmacos-option-as-alt=false\u{2028}macos-option-as-alt=false\n"
            + "\u{a0}macos-option-as-alt=false\nmacos-option-as-alt=\u{a0}false\n"
            + "config-file = \"?folder/other file\"\nfont-family = \"\"\nfont-family = \"Mono\"\n"
            + "future = \"a\\b=#c\"\nfuture = \"open\n\u{feff}later=1\n"
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(\.key) == [
            "\u{a0}macos-option-as-alt", "macos-option-as-alt", "config-file",
            "font-family", "font-family", "future", "future", "\u{feff}later"
        ])
        #expect(file.entries.map(\.value) == [
            "false", "\u{a0}false", "?folder/other file", "", "Mono", "a\\b=#c", "\"open", "1"
        ])
        #expect(file.diagnostics.map(\.origin.line) == [3])
        #expect(file.optionAsAlt.resolved(layoutID: us) == .both)
    }

    @Test func byteLimitAppliesBeforeTrimmingAndStopsReading() {
        let line = "x=" + String(repeating: "é", count: 2046)
        let file = ConfigurationFile(line + "\n" + line + " \nmacos-option-as-alt=false", source: source)
        #expect(file.entries.map(\.key) == ["x"])
        #expect(file.diagnostics.map(\.issue) == [.lineTooLong])
        #expect(file.diagnostics.map(\.origin.line) == [2])
        #expect(file.optionAsAlt.resolved(layoutID: us) == .both)
    }
}

extension ConfigurationFileTests {
    @Test func onlyOneInitialByteOrderMarkIsRemoved() throws {
        let bytes = Array("\u{feff}\u{feff}macos-option-as-alt=false".utf8)
        let text = try #require(String(validating: bytes, as: UTF8.self))
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(\.key) == ["\u{feff}macos-option-as-alt"])
        #expect(file.optionAsAlt.resolved(layoutID: us) == .both)
    }

    @Test func pinnedLineLimitIncludesCRAndExcludesLFAndInitialBOM() {
        for (ending, limit) in [("", 4094), ("\n", 4094), ("\r\n", 4093)] {
            let tail = ending.isEmpty ? "" : ending + "next=1"
            let value = String(repeating: "b", count: limit - 2)
            let line = "\u{feff}x=" + value
            let exact = ConfigurationFile(line + tail, source: source)
            #expect(exact.diagnostics.isEmpty)
            #expect(exact.entries.map(\.key) == (tail.isEmpty ? ["x"] : ["x", "next"]))
            #expect(exact.entries.first?.value == value)
            let over = ConfigurationFile(line + "b" + tail, source: source)
            #expect(over.entries.isEmpty)
            #expect(over.diagnostics.map(\.issue) == [.lineTooLong])
            #expect(over.diagnostics.map(\.origin.line) == [1])
        }
    }

    @Test func overlongCommentStopsBeforeLaterAssignments() {
        let text = "macos-option-as-alt=right\n#" + String(repeating: "x", count: 4094)
            + "\nmacos-option-as-alt=false"
        let file = ConfigurationFile(text, source: source)
        #expect(file.diagnostics.map(\.origin.line) == [2])
        #expect(file.optionAsAlt.resolved(layoutID: us) == .right)
    }

    @Test func malformedTokensStayDistinctAndInvalidValuesKeepEarlierSetting() {
        let text = " = = \nx=\"unclosed\nz=\"\na=\0b\nx\0=y\n"
            + "macos-option-as-alt=left\nmacos-option-as-alt=\"right\nmacos-option-as-alt"
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.prefix(5).map(\.key) == ["", "x", "z", "a", "x\0"])
        #expect(file.entries.map(\.value) == ["=", "\"unclosed", "\"", "\0b", "y", "left", "\"right", nil])
        #expect(file.diagnostics.map(\.origin.line) == [7, 8])
        #expect(file.diagnostics.map(\.issue) == [.optionAsAlt(.invalidValue("\"right")), .optionAsAlt(.valueRequired)])
        #expect(file.optionAsAlt.resolved(layoutID: us) == .left)
    }

    @Test func repeatedIncludesAndBindingsKeepTheirRelativeOrder() {
        let text = """
        config-file = "?theme one"
        keybind = super+t=unbind
        config-file = second
        keybind = super+t=new_tab
        config-file = "?theme one"
        """
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(\.key) == ["config-file", "keybind", "config-file", "keybind", "config-file"])
        #expect(file.entries.map(\.value) == ["?theme one", "super+t=unbind", "second", "super+t=new_tab", "?theme one"])
        #expect(file.entries.map(\.origin.line) == [1, 2, 3, 4, 5])
    }
}
