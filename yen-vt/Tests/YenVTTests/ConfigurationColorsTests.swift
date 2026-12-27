import Testing
@testable import YenVT

struct ConfigurationColorsTests {
    private func rgb(_ r: UInt8, _ g: UInt8, _ b: UInt8) -> RGBColor {
        RGBColor(red: r, green: g, blue: b)
    }

    private func reader(_ bytes: [UInt8]) -> ConfigurationTraversal.Reader {
        var input = Optional(bytes)
        return {
            defer { input = nil }
            return input
        }
    }

    @Test func vtColorInvalidOverridesReportOriginalFilesAndLines() throws {
        let root = Array("foreground\nconfig-file=/extra\ntheme=First\ncursor-color=red\u{0}blue".utf8)
        let extra = Array("palette=256=red\nselection-foreground=".utf8) + [0xff]
        let theme = Array("foreground=#abc\nbackground=cell-foreground\npalette=1=green\ncursor-color=white".utf8)
        let load = ConfigurationTraversal(rootBytes: Array("/config".utf8), resolveRelative: { _, _ in .failure(.other) }) {
            .success(reader($0 == Array("/config".utf8) ? root : extra))
        }
        let result = load.resolvingTheme(.dark, paths: .init(user: "/user", bundled: nil, home: nil)) { _ in
            .success(reader(theme))
        }
        #expect(result.diagnostics.isEmpty && result.traversalDiagnostics.isEmpty)
        #expect(result.file.errors.map(\.origin) == [
            .init(source: "/user/First", line: 2), .init(source: "/config", line: 1),
            .init(source: "/config", line: 4), .init(source: "/extra", line: 1), .init(source: "/extra", line: 2)
        ])
        #expect(result.file.errors.map(\.issue) == [
            .color(.background, .invalidValue(Array("cell-foreground".utf8))),
            .color(.foreground, .valueRequired),
            .color(.cursorColor, .invalidValue(Array("red\u{0}blue".utf8))),
            .color(.palette, .invalidValue(Array("256=red".utf8))),
            .color(.selectionForeground, .invalidValue([0xff]))
        ])
        let colors = result.file.colors
        #expect(colors.foreground == rgb(170, 187, 204))
        #expect(colors.cursorColor == .rgb(rgb(255, 255, 255)))
        #expect(colors.palette == [1: rgb(0, 255, 0)])
        #expect(colors.origins[.foreground] == .init(source: "/user/First", line: 1))
        #expect(colors.paletteOrigins[1] == .init(source: "/user/First", line: 3))
    }

    @Test func vtColorNamedAndCellValuesKeepTheirRolesInThePane() {
        let file = ConfigurationFile("""
        foreground = " Forest GREEN "
        background = rgbi:1.0/.5/0
        cursor-color = cell-background
        cursor-text = cell-foreground
        selection-foreground = rgb:7f/a0a0/0
        selection-background = medium spring green
        palette = 0b1 = black
        palette = 0o7=#345
        palette = 0xF=0A0B0C
        palette = 255=LawnGreen
        """, source: "named")
        let colors = file.colors
        #expect(file.errors.isEmpty)
        #expect(colors.cursorColor == .cellBackground && colors.cursorText == .cellForeground)
        #expect(colors.selectionForeground == .rgb(rgb(127, 160, 0)))
        #expect(colors.selectionBackground == .rgb(rgb(0, 250, 154)))
        #expect(colors.paneTheme == PaneTheme(
            foreground: rgb(34, 139, 34), background: rgb(255, 127, 0),
            cursorColors: CursorColors(fill: .cellBackground, text: .cellForeground),
            palette: [1: rgb(0, 0, 0), 7: rgb(51, 68, 85), 15: rgb(10, 11, 12), 255: rgb(124, 252, 0)],
            selectionColors: SelectionColors(foreground: .rgb(rgb(127, 160, 0)), background: .rgb(rgb(0, 250, 154)))
        ))
    }

    @Test func vtColorResetsRestoreDefaultsAndClearTheEntirePalette() {
        let file = ConfigurationFile("""
        foreground=red
        background=white
        cursor-color=#fff
        cursor-text=cell-foreground
        selection-foreground=yellow
        selection-background=blue
        palette=0=red
        palette=255=white
        foreground=
        background=""
        cursor-color=
        cursor-text=
        selection-foreground=
        selection-background=
        palette=
        palette=7=red
        """, source: "clear")
        let colors = file.colors
        #expect(file.errors.isEmpty)
        #expect(colors.paneTheme == PaneTheme(
            foreground: rgb(255, 255, 255), background: rgb(40, 44, 52), cursor: nil, palette: [7: rgb(255, 0, 0)]
        ))
        #expect(colors.cursorColor == nil && colors.cursorText == nil)
        #expect(colors.selectionForeground == nil && colors.selectionBackground == nil)
        #expect(colors.origins[.foreground] == .init(source: "clear", line: 9))
        #expect(colors.origins[.cursorColor] == .init(source: "clear", line: 11))
        #expect(colors.paletteOrigins == [7: .init(source: "clear", line: 16)])
    }

    @Test func vtColorAppearanceReplaysOverridesOnceAndKeepsEarlierSnapshots() {
        let root = Array("foreground=green\ntheme=light:Day,dark:Night\nconfig-file=/more".utf8)
        let child = Array("cursor-text=\npalette=1=blue\nselection-foreground=cell-background".utf8)
        let load = ConfigurationTraversal(rootBytes: Array("/main".utf8), resolveRelative: { _, _ in .failure(.other) }) {
            .success(reader($0 == Array("/main".utf8) ? root : child))
        }
        let paths = ConfigurationTheme.Paths(user: "/user", bundled: "/package", home: nil)
        var attempts = [[UInt8]]()
        func select(_ appearance: ConfigurationTheme.Appearance) -> ConfigurationFile {
            load.resolvingTheme(appearance, paths: paths) { path in
                attempts.append(path)
                if path == Array("/user/Day".utf8) {
                    return .success(reader(Array("foreground=red\ncursor-color=#ff5100\ncursor-text=black\npalette=2=white".utf8)))
                }
                guard path == Array("/package/Night".utf8) else { return .failure(.missing) }
                return .success(reader(Array("background=black\npalette=1=red\nselection-background=cell-foreground".utf8)))
            }.file
        }
        let day = select(.light)
        let night = select(.dark)
        #expect(attempts == [Array("/user/Day".utf8), Array("/user/Night".utf8), Array("/package/Night".utf8)])
        #expect(day.errors.isEmpty && night.errors.isEmpty)
        #expect(day.colors.foreground == rgb(0, 255, 0) && day.colors.cursorText == nil)
        #expect(day.colors.paneTheme.cursor == rgb(255, 81, 0))
        #expect(day.colors.palette[2] == rgb(255, 255, 255))
        #expect(night.colors.paneTheme == PaneTheme(
            foreground: rgb(0, 255, 0), background: rgb(0, 0, 0), cursor: nil, palette: [1: rgb(0, 0, 255)],
            selectionColors: SelectionColors(foreground: .cellBackground, background: .cellForeground)
        ))
        #expect(night.colors.selectionForeground == .cellBackground && night.colors.selectionBackground == .cellForeground)
        #expect(night.colors.origins[.background] == .init(source: "/package/Night", line: 1))
        #expect(night.colors.paletteOrigins[1] == .init(source: "/more", line: 2))
        #expect(day.colors.origins[.foreground] == .init(source: "/main", line: 1))
    }
}
