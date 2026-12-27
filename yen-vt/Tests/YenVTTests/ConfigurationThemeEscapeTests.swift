import Testing
@testable import YenVT

struct ConfigurationThemeEscapeTests {
    private func resolve(_ text: String, _ appearance: ConfigurationTheme.Appearance) -> ConfigurationTheme.Resolution {
        let root = "theme=Base\ntheme=light:\(text),dark:Night\n"
        var input = Optional(Array(root.utf8))
        let source = ConfigurationTraversal(rootBytes: Array("/root".utf8), resolveRelative: { _,_ in .failure(.missing) }) { _ in
            .success {
                defer { input = nil }
                return input
            }
        }
        return source.resolvingTheme(appearance, paths: .init(user: "/themes", bundled: nil, home: nil)) { _ in
            .success { nil }
        }
    }

    @Test func unquotedThemeEscapesStayLiteralInBothAppearances() {
        for name in [#"\u{D800}"#, #"\u{dfff}"#, #"\u{1F600}"#, #"\x41"#] {
            let light = resolve(name, .light)
            #expect(light.path == Array("/themes/\(name)".utf8))
            #expect(light.diagnostics.isEmpty)
            let dark = resolve(name, .dark)
            #expect(dark.path == Array("/themes/Night".utf8))
            #expect(dark.diagnostics.isEmpty)
        }
        let decoded = resolve(#""\u{41}""#, .light)
        #expect(decoded.path == Array("/themes/A".utf8))
        #expect(decoded.diagnostics.isEmpty)
    }

    @Test func invalidQuotedScalarsAndMalformedEscapesKeepThePreviousTheme() {
        for name in [#""\u{D800}""#, #""\u{dfff}""#, #"\u{110000}"#, #"\u{}"#, #"\u{xy}"#, #"\xg0"#] {
            let result = resolve(name, .dark)
            #expect(result.path == Array("/themes/Base".utf8))
            #expect(result.diagnostics.map(\.issue) == [.invalidValue])
        }
    }
}
