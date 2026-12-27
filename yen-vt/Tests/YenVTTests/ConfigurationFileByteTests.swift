import Testing
@testable import YenVT

struct ConfigurationFileByteTests {
    private let source = "generated/config.yen"

    @Test func malformedFamilyRetainsBothNeighbors() {
        let bytes = Array("\u{feff}font-family=One\r\nfont-family = Men".utf8)
            + [0xff, 0xfe] + Array("lo\r\nfont-family=Two".utf8)
        let file = ConfigurationFile(bytes: bytes, source: source)
        #expect(file.entries.map(\.value) == ["One", "Two"])
        #expect(file.entries.map(\.origin.line) == [1, 3])
        #expect(file.diagnostics == [.init(origin: .init(source: source, line: 2),
                                           issue: .invalidUTF8(key: "font-family"))])
    }

    @Test func invalidFeatureRejectsTheEntireAssignmentAndKeepsEarlierFeatures() {
        var bytes = Array("font-feature=+liga\nfont-feature=-kern,abcd".utf8)
        bytes += [0xed, 0xa0, 0x80]
        bytes += Array(",+ss01\nfont-feature=-calt".utf8)
        let file = ConfigurationFile(bytes: bytes, source: source)
        let features = file.fontFeatures.resolved(includingDefaults: false)
        #expect(features.map(\.tag) == [Array("liga".utf8), Array("calt".utf8)])
        #expect(features.map(\.value) == [1, 0])
        #expect(file.diagnostics.map(\.issue) == [.invalidUTF8(key: "font-feature")])
    }

    @Test func invalidOptionNeitherResetsNorBlocksTheNextAssignment() {
        let prefix = Array("macos-option-as-alt=left\nmacos-option-as-alt=".utf8) + [0xc0, 0x80]
        let first = ConfigurationFile(bytes: prefix, source: source)
        #expect(first.optionAsAlt.resolved(layoutID: nil) == .left)
        #expect(first.diagnostics.map(\.issue) == [.invalidUTF8(key: "macos-option-as-alt")])
        let bytes = prefix + Array("\nmacos-option-as-alt=right\nmacos-option-as-alt=\u{fffd}".utf8)
        let file = ConfigurationFile(bytes: bytes, source: source)
        #expect(file.optionAsAlt.resolved(layoutID: nil) == .right)
        #expect(file.diagnostics.map(\.origin.line) == [2, 4])
        #expect(file.diagnostics.map(\.issue) == [
            .invalidUTF8(key: "macos-option-as-alt"), .optionAsAlt(.invalidValue("\u{fffd}"))
        ])
    }

    @Test func diagnosticsStayInOrderAndOverflowStopsScanning() {
        var bytes = Array("font-feature\n#".utf8)
        bytes += [255]
        bytes += Array("\nfont-style-bold=\"".utf8)
        bytes += [0xe2, 0x82]
        bytes += Array("\"\nmacos-option-as-alt=bad\n".utf8)
        bytes += Array(repeating: 32, count: 4095)
        bytes += Array("\nfont-family=ignored".utf8)
        let file = ConfigurationFile(bytes: bytes, source: source)
        #expect(file.entries.map(\.origin.line) == [1, 4])
        #expect(file.diagnostics.map(\.origin.line) == [1, 3, 4, 5])
        #expect(file.diagnostics.map(\.issue) == [
            .fontFeatureValueRequired, .invalidUTF8(key: "font-style-bold"),
            .optionAsAlt(.invalidValue("bad")), .lineTooLong
        ])
    }

    @Test func rejectsMalformedFontNames() {
        let keys = [
            "font-family", "font-family-bold", "font-family-italic", "font-family-bold-italic",
            "font-style", "font-style-bold", "font-style-italic", "font-style-bold-italic"
        ]
        for key in keys {
            let bytes = Array("\(key)=Men".utf8) + [255]
            let file = ConfigurationFile(bytes: bytes, source: source)
            #expect(file.entries.isEmpty)
            #expect(file.diagnostics.map(\.issue) == [.invalidUTF8(key: key)])
        }
    }

    @Test func validBytesMatchTextIncludingSecondBOMAndReset() {
        let text = "\u{feff}\u{feff}x=y\nfont-feature=+liga\nfont-feature=\nfont-feature=-kern\n"
            + "macos-option-as-alt=right\r\nmacos-option-as-alt=\nfont-family=\u{fffd}\nfont-feature"
        let plain = ConfigurationFile(text, source: source)
        let bytes = ConfigurationFile(bytes: Array(text.utf8), source: source)
        #expect(bytes.entries.map(\.origin.line) == Array(1...8))
        #expect(bytes.entries.map(\.key) == [
            "\u{feff}x", "font-feature", "font-feature", "font-feature",
            "macos-option-as-alt", "macos-option-as-alt", "font-family", "font-feature"
        ])
        #expect(bytes.entries.map(\.value) == ["y", "+liga", "", "-kern", "right", "", "\u{fffd}", nil])
        #expect(bytes.diagnostics == [.init(origin: .init(source: source, line: 8),
                                            issue: .fontFeatureValueRequired)])
        let features = bytes.fontFeatures.resolved(includingDefaults: false)
        #expect(features.map(\.tag) == [Array("kern".utf8)])
        #expect(features.map(\.value) == [0])
        #expect(bytes.optionAsAlt.resolved(layoutID: nil) == .none)
        #expect(bytes.optionAsAlt.resolved(layoutID: "com.apple.keylayout.US") == .both)
        #expect(bytes.entries == plain.entries)
        #expect(bytes.diagnostics == plain.diagnostics)
        #expect(bytes.fontFeatures.resolved() == plain.fontFeatures.resolved())
        #expect(bytes.optionAsAlt.resolved(layoutID: nil) == plain.optionAsAlt.resolved(layoutID: nil))
    }

    @Test func malformedSizeKeepsPreviousSizeAndFollowingFamily() {
        let bytes = Array("font-size=14\nfont-size=1".utf8) + [0xff] + Array("\nfont-family=Two\n".utf8)
        let file = ConfigurationFile(bytes: bytes, source: source)
        #expect(file.entries.map(\.value) == ["14", "Two"])
        #expect(file.entries.map(\.origin.line) == [1, 3])
        // The typed values own the error of a size.
        let values = ConfigurationValues.resolve(file, themesDiffer: false, host: ConfigurationValuesTests.host)
        #expect(values.values.fontSize == 14 && file.diagnostics.isEmpty)
        #expect(values.diagnostics.map(\.origin) == [.init(source: source, line: 2)])
    }

    @Test func aByteValueOfAnyOtherSettingIsKept() {
        // The engine keeps the bytes of a title: it copies the value without a UTF-8 check.
        for key in ["title", "command", "env", "working-directory"] {
            let value = Array((key == "env" ? "A=caf" : "caf").utf8) + [0xe9]
            let file = ConfigurationFile(bytes: Array("\(key)=".utf8) + value, source: "bytes")
            let result = ConfigurationValues.resolve(file, themesDiffer: false, host: ConfigurationValuesTests.host)
            #expect(Shown.lines(of: result.values)[key] == [Shown.latin(value)])
            #expect(result.diagnostics.isEmpty)
        }
    }
}
