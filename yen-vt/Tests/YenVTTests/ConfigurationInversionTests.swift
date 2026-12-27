import Testing
@testable import YenVT

struct ConfigurationInversionTests {
    private func read(_ text: String) -> ConfigurationTraversal.Reader {
        var bytes = Optional(Array(text.utf8))
        return {
            defer { bytes = nil }
            return bytes
        }
    }

    @Test func legacyInversionOverridesBothThemeRolesAndRecordsTheirOrigins() {
        let theme = "cursor-color=red\ncursor-text=blue\nselection-foreground=red\nselection-background=blue"
        for suffix in ["", "=1", "=t", "=T", "=true"] {
            let root = "theme=Base\ncursor-invert-fg-bg\(suffix)\nselection-invert-fg-bg\(suffix)"
            let traversal = ConfigurationTraversal(rootBytes: Array("/root".utf8), resolveRelative: { _,_ in .failure(.missing) }) { _ in
                .success(read(root))
            }
            let result = traversal.resolvingTheme(.dark, paths: .init(user: "/user", bundled: nil, home: nil)) { _ in
                .success(read(theme))
            }
            let c = result.file.colors
            #expect(result.file.errors.isEmpty)
            #expect(c.cursorColor == .cellForeground && c.cursorText == .cellBackground)
            #expect(c.selectionForeground == .cellBackground && c.selectionBackground == .cellForeground)
            #expect(c.paneTheme.cursor == nil)
            for key in [ConfigurationColors.Key.cursorColor, .cursorText, .selectionForeground, .selectionBackground] {
                let line = key == .cursorColor || key == .cursorText ? 2 : 3
                #expect(c.origins[key] == .init(source: "/root", line: line))
            }
        }
    }

    @Test func disabledInversionPreservesEarlierValuesAndLaterAssignmentsWin() {
        for value in ["0", "f", "F", "false"] {
            let text = """
            cursor-invert-fg-bg=true
            cursor-text=#010203
            cursor-invert-fg-bg=\(value)
            selection-background=#010203
            selection-invert-fg-bg=\(value)
            """
            let file = ConfigurationFile(text, source: "overrides")
            let color = ConfigurationColors.TerminalColor.rgb(RGBColor(red: 1, green: 2, blue: 3))
            #expect(file.errors.isEmpty)
            #expect(file.colors.cursorColor == .cellForeground)
            #expect(file.colors.cursorText == color)
            #expect(file.colors.selectionBackground == color)
            #expect(file.colors.selectionForeground == nil)
            #expect(file.colors.origins[.cursorColor]?.line == 1)
            #expect(file.colors.origins[.cursorText]?.line == 2)
            #expect(file.colors.origins[.selectionBackground]?.line == 4)
        }
    }

    @Test func invalidLegacyBooleansReportTheirExactBytesWithoutChangingColors() {
        for token in [[], [0xff], Array("yes".utf8), Array("TRUE".utf8), Array("off".utf8)] {
            var bytes = Array("cursor-text=cell-foreground\ncursor-invert-fg-bg=".utf8) + token
            bytes += Array("\nselection-invert-fg-bg=".utf8) + token
            let file = ConfigurationFile(bytes: bytes, source: "config")
            #expect(file.colors.cursorText == .cellForeground)
            #expect(file.colors.cursorColor == nil && file.colors.selectionForeground == nil)
            #expect(file.errors.map(\.origin.line) == [2, 3])
            let invalid = file.errors.compactMap { entry -> String? in
                guard case .color(let key, .invalidValue(let raw)) = entry.issue, raw == token else { return nil }
                return key.rawValue
            }
            #expect(invalid == ["cursor-invert-fg-bg", "selection-invert-fg-bg"])
        }
    }

    @Test func badOverridesKeepThemeValuesAcrossRepeatedAppearanceChanges() {
        let settings = "theme=light:Day,dark:Night\npalette=256=red\ncursor-invert-fg-bg=TRUE"
        let load = ConfigurationTraversal(rootBytes: Array("/config".utf8), resolveRelative: { _, _ in .failure(.missing) }) { _ in
            .success(read(settings))
        }
        for mode in [ConfigurationTheme.Appearance.light, .dark, .light] {
            let result = load.resolvingTheme(mode, paths: .init(user: "/themes", bundled: nil, home: nil)) { path in
                let shared = "\ncursor-color=cell-background\npalette=7=#010203"
                if path == Array("/themes/Day".utf8) { return .success(read("background=#ffffff" + shared)) }
                if path == Array("/themes/Night".utf8) { return .success(read("background=#eeeeee" + shared)) }
                return .failure(.missing)
            }
            let level: UInt8 = mode == .light ? 255 : 238
            let colors = result.file.colors
            #expect(colors.background == RGBColor(red: level, green: level, blue: level))
            #expect(colors.cursorColor == .cellBackground && colors.cursorText == nil)
            #expect(colors.palette == [7: RGBColor(red: 1, green: 2, blue: 3)])
            #expect(result.diagnostics.isEmpty && result.traversalDiagnostics.isEmpty)
            #expect(result.file.errors.map(\.origin) == [
                .init(source: "/config", line: 2), .init(source: "/config", line: 3)
            ])
            #expect(result.file.errors.compactMap { item -> String? in
                guard case .color(let key, .invalidValue(let value)) = item.issue else { return nil }
                return key.rawValue + "=" + String(decoding: value, as: UTF8.self)
            } == ["palette=256=red", "cursor-invert-fg-bg=TRUE"])
        }
    }
}
