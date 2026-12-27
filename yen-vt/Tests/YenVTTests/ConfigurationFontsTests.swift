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
        #expect(file.errors.map(\.issue) == keys.map { .fontValueRequired(key: $0) })
    }

    @Test func vtFontKeyRepeatedNamesRemainOrderedAndStylesStayLocal() {
        let file = ConfigurationFile("""
        font-family = "  Mono, A  "
        font-family = Mono
        font-family = Mono
        font-family-italic = Face=Book
        font-style = Book
        font-style-bold = false
        font-style-italic = False
        font-style-bold-italic = " default "
        """, source: "faces")
        let regular = file.fonts[.regular]
        #expect(file.errors.isEmpty)
        #expect(regular.families.map(\.name) == ["  Mono, A  ", "Mono", "Mono"])
        #expect(regular.families.map(\.origin.line) == [1, 2, 3])
        #expect(file.fonts[.bold].families == regular.families)
        #expect(file.fonts[.italic].families.map(\.name) == ["Face=Book"])
        #expect(file.fonts[.boldItalic].families == regular.families)
        #expect(regular.style == .named("Book"))
        #expect(file.fonts[.bold].style == .disabled)
        #expect(file.fonts[.italic].style == .named("False"))
        #expect(file.fonts[.boldItalic].style == .named(" default "))
    }

    @Test func vtFontKeyInvalidNamesKeepThePreviousSettingAndBytes() {
        let name = "Fu\u{308}nf\u{0}Mono"
        var bytes = Array("font-family=\(name)\nfont-style-bold=Heavy\nfont-family=".utf8)
        bytes += [0xc0, 0x80] + Array("\nfont-style-bold=".utf8) + [0xed, 0xa0, 0x80]
        bytes += Array("\nfont-style-bold\nfont-family\nfont-family=\u{fffd}".utf8)
        let file = ConfigurationFile(bytes: bytes, source: "bytes")
        #expect(file.fonts[.bold].families.map { Array($0.name.utf8) } == [Array(name.utf8), [0xef, 0xbf, 0xbd]])
        #expect(file.fonts[.bold].style == .named("Heavy"))
        #expect(file.fonts[.bold].styleOrigin == .init(source: "bytes", line: 2))
        #expect(file.errors.map(\.origin.line) == [3, 4, 5, 6])
        #expect(file.errors.map(\.issue) == [
            .invalidUTF8(key: "font-family"), .invalidUTF8(key: "font-style-bold"),
            .fontValueRequired(key: "font-style-bold"), .fontValueRequired(key: "font-family")
        ])
    }

    @Test func vtFontKeyClearsAndInheritanceFollowThemeRootAndIncludeOrder() {
        func read(_ text: String) -> ConfigurationTraversal.Reader {
            var input = Optional(Array(text.utf8))
            return {
                defer { input = nil }
                return input
            }
        }

        let root = "theme=Base\nfont-family=\nfont-family=Root\nfont-style-italic=default\nconfig-file=child"
        let child = "font-family-bold=\"\"\nfont-family=Last\nfont-style-bold=\nfont-variation-bold=wght=650"
        let theme = "font-family=Theme\nfont-family-bold=Heavy\nfont-style-bold=false\nfont-style-italic=Book"
        let traversal = ConfigurationTraversal(rootBytes: Array("/main".utf8), resolveRelative: { directory, path in
            .success(directory + path)
        }) { path in
            if path == Array("/main".utf8) { return .success(read(root)) }
            if path == Array("/child".utf8) { return .success(read(child)) }
            return .failure(.missing)
        }
        let result = traversal.resolvingTheme(.light, paths: .init(user: "/themes", bundled: nil, home: nil)) { path in
            guard path == Array("/themes/Base".utf8) else { return .failure(.missing) }
            return .success(read(theme + "\nfont-family-bold-italic=Both\nfont-feature=-liga, +kern"))
        }
        let file = result.file
        #expect(result.diagnostics.isEmpty && result.traversalDiagnostics.isEmpty && file.errors.isEmpty)
        #expect(file.entries.last?.origin == .init(source: "/child", line: 4))
        #expect(file.fonts[.bold].families.map(\.name) == ["Root", "Last"])
        #expect(file.fonts[.bold].families.map(\.origin) == [.init(source: "/main", line: 3), .init(source: "/child", line: 2)])
        #expect(file.fonts[.boldItalic].families.map(\.name) == ["Both"])
        #expect(file.fonts[.bold].style == .default && file.fonts[.italic].style == .default)
        #expect(file.fonts[.bold].styleOrigin == .init(source: "/child", line: 3))
        #expect(file.fonts[.italic].styleOrigin == .init(source: "/main", line: 4))
        #expect(file.fontVariations[.bold].map(\.value) == [650])
        #expect(file.fontVariations[.regular].isEmpty)
        #expect(file.fontFeatures.resolved().map(\.value) == [1, 0, 1])
    }
}
