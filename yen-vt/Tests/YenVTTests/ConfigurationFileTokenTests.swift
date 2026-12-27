import Testing
@testable import YenVT

struct ConfigurationFileTokenTests {
    private typealias Token = ConfigurationScanner.Token
    private typealias Origin = ConfigurationFile.Origin

    private func append(_ bytes: [UInt8], _ source: String, _ kind: ConfigurationFile.InputKind = .configuration,
                        to file: inout ConfigurationFile) {
        var input = Optional(bytes)
        _ = file.append(source: source, kind: kind) { defer { input = nil }; return input }
    }

    private func entry(_ source: String, _ line: Int, _ key: String, _ value: String?) -> Token {
        .entry(.init(origin: Origin(source: source, line: line), key: key, value: value))
    }

    @Test func vtFileTokensKeepSourceOrderAndBytes() {
        var file = ConfigurationFile()
        append(Array("title = ".utf8) + [0xff] + Array("\nnope\n".utf8) + [0xfe] + Array(" = b".utf8), "/a", to: &file)
        append([], "/empty", to: &file)
        append(Array("# note".utf8), "/note", to: &file)
        append(Array("class = c".utf8), "/b", to: &file)

        #expect(file.tokens == [
            .malformed(origin: Origin(source: "/a", line: 1), key: Array("title".utf8), value: [0xff]),
            entry("/a", 2, "nope", nil),
            .malformed(origin: Origin(source: "/a", line: 3), key: [0xfe], value: [0x62]),
            entry("/b", 1, "class", "c")
        ])
        #expect(file.loadedFiles == [
            .init(source: "/a", kind: .configuration, isEmpty: false, tokenEnd: 3),
            .init(source: "/empty", kind: .configuration, isEmpty: true, tokenEnd: 3),
            .init(source: "/note", kind: .configuration, isEmpty: false, tokenEnd: 3),
            .init(source: "/b", kind: .configuration, isEmpty: false, tokenEnd: 4)
        ])
    }

    @Test func vtFileTokensPutTheThemeBeforeTheReplayedFiles() {
        var user = ConfigurationFile()
        append([0xff] + Array(" = 1\ntitle = mine".utf8), "/user", to: &user)
        var theme = ConfigurationFile()
        append(Array("title = theme".utf8), "/theme", .theme, to: &theme)
        theme.replay(user)

        #expect(theme.tokens == [entry("/theme", 1, "title", "theme")] + user.tokens)
        #expect(theme.loadedFiles == [
            .init(source: "/theme", kind: .theme, isEmpty: false, tokenEnd: 1),
            .init(source: "/user", kind: .configuration, isEmpty: false, tokenEnd: 3)
        ])
    }

    @Test func vtFileTokensOmitAnOversizedLine() {
        var file = ConfigurationFile()
        append(Array("title = a\n".utf8) + Array(repeating: 0x61, count: 5000), "/a", to: &file)
        #expect(file.tokens == [entry("/a", 1, "title", "a")])
        #expect(file.loadedFiles.map(\.tokenEnd) == [1])
    }
}
