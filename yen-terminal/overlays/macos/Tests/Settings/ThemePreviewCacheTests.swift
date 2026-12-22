import SwiftUI
import Testing
@testable import YEN

@Suite(.serialized)
struct ThemePreviewCacheTests {
    private static let theme = "background = #101820\nforeground = #F8F9FA\ncursor-color = #FFB703\npalette = 1=#ff0000\n"

    @Test func aThemeFileIsParsedAgainOnlyAfterItWasSaved() throws {
        try withThemeFile(Self.theme) { path, save in
            let first = ThemeInfo(name: "unit", path: path)
            let rescanned = ThemeInfo(name: "unit", path: path)
            #expect(rescanned == first)
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 1)

            // Saved with the same colors: it draws the same, so no observer republishes.
            try save(Self.theme)
            let resaved = ThemeInfo(name: "unit", path: path)
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 2)
            #expect(resaved == first)
            #expect(resaved.hashValue == first.hashValue)
        }
    }

    @Test func aRecolorKeepsTheIdentityAndBreaksEquality() throws {
        try withThemeFile(Self.theme) { path, save in
            let first = ThemeInfo(name: "unit", path: path)
            let firstStudio = SettingsStudioTheme(theme: first)
            #expect(rgb(firstStudio.palette[0]) == [255, 0, 0])

            try save(Self.theme.replacingOccurrences(of: "#ff0000", with: "#00ff00"))

            // A list row is updated in place, and its observers are told.
            let recolored = ThemeInfo(name: "unit", path: path)
            #expect(recolored.id == first.id)
            #expect(recolored != first)
            let recoloredStudio = SettingsStudioTheme(theme: recolored)
            #expect(rgb(recoloredStudio.palette[0]) == [0, 255, 0])
            #expect(recoloredStudio != firstStudio)
        }
    }

    private func withThemeFile(
        _ contents: String, _ operation: (_ path: String, _ save: @escaping (String) throws -> Void) throws -> Void
    ) throws {
        let path = "\(NSTemporaryDirectory())/theme-preview-cache-\(UUID().uuidString)"
        let save = { (contents: String) in try contents.write(toFile: path, atomically: true, encoding: .utf8) }
        ThemeInfo._testResetPreviewCache()
        defer {
            ThemeInfo._testResetPreviewCache()
            try? FileManager.default.removeItem(atPath: path)
        }
        try save(contents)
        try operation(path, save)
    }
}
