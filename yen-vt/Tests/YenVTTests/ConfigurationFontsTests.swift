import Testing
@testable import YenVT

struct ConfigurationFontsTests {
    @Test func vtFontKeyBareFaceSettingsRequireValuesAtTheirOwnLines() {
        let keys = ["", "-bold", "-italic", "-bold-italic"].flatMap {
            ["font-family" + $0, "font-style" + $0]
        }
        let file = ConfigurationFile(keys.joined(separator: "\n"), source: "names")
        #expect(file.entries.map(\.key) == keys)
        #expect(file.errors.map(\.origin) == (1...8).map { .init(source: "names", line: $0) })
    }
}
