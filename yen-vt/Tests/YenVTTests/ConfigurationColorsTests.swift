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
    }
}
