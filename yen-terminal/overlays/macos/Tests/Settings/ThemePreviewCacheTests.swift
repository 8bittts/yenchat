import AppKit
import Foundation
import SwiftUI
import Testing
@testable import YEN

@Suite(.serialized)
struct ThemePreviewCacheTests {
    @Test func previewCacheOnlyStoresOneEntryForRepeatedLoadsOfSamePath() throws {
        try withCleanPreviewCache {
            let path = try makeTempThemeFile(contents: """
            background = #111111
            foreground = #EEEEEE
            cursor-color = #FF5100
            """)
            defer { try? FileManager.default.removeItem(atPath: path) }

            for _ in 0..<5 {
                _ = ThemeInfo(name: "unit-repeat", path: path, bundled: false)
            }

            #expect(ThemeInfo._testPreviewCacheContains(path: path))
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 1)
        }
    }

    @Test func previewCacheReparsesModifiedFileWithoutGrowingCardinality() throws {
        try withCleanPreviewCache {
            let path = try makeTempThemeFile(contents: """
            background = #101820
            foreground = #F8F9FA
            cursor-color = #FFB703
            """)
            defer { try? FileManager.default.removeItem(atPath: path) }

            _ = ThemeInfo(name: "unit-modified", path: path, bundled: false)
            #expect(ThemeInfo._testPreviewCacheContains(path: path))
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 1)

            try rewriteThemeFile(
                at: path,
                contents: """
                background = #0B132B
                foreground = #F4F4F9
                cursor-color = #6FFFE9
                """,
                modificationDate: Date(timeIntervalSinceNow: 5)
            )

            _ = ThemeInfo(name: "unit-modified", path: path, bundled: false)

            #expect(ThemeInfo._testPreviewCacheContains(path: path))
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 2)
        }
    }

    @Test func previewCacheGrowthTracksUniqueThemePathsOnly() throws {
        try withCleanPreviewCache {
            let paths = try [
                """
                background = #1B1B1E
                foreground = #FBFFFE
                cursor-color = #F65A83
                """,
                """
                background = #102542
                foreground = #F7FFF7
                cursor-color = #7CC6FE
                """,
                """
                background = #201A23
                foreground = #F4EDEA
                cursor-color = #FF6A3D
                """
            ].map(makeTempThemeFile(contents:))

            defer {
                for path in paths {
                    try? FileManager.default.removeItem(atPath: path)
                }
            }

            for _ in 0..<4 {
                for (index, path) in paths.enumerated() {
                    _ = ThemeInfo(name: "unit-\(index)", path: path, bundled: false)
                }
            }

            for path in paths {
                #expect(ThemeInfo._testPreviewCacheContains(path: path))
                #expect(ThemeInfo._testPreviewParseCount(for: path) == 1)
            }
        }
    }

    @Test func themeInfoEqualityAndIdentityFollowTheFile() throws {
        try withCleanPreviewCache {
            let path = try makeTempThemeFile(contents: """
            background = #101820
            foreground = #F8F9FA
            cursor-color = #FFB703
            """)
            defer { try? FileManager.default.removeItem(atPath: path) }

            let first = ThemeInfo(name: "unit-identity", path: path, bundled: false)
            let rescanned = ThemeInfo(name: "unit-identity", path: path, bundled: false)
            // A second scan of an unchanged file is the same theme.
            #expect(first == rescanned)
            #expect(first.id == rescanned.id)

            try rewriteThemeFile(
                at: path,
                contents: """
                background = #F5E0DC
                foreground = #F8F9FA
                cursor-color = #FFB703
                """,
                modificationDate: Date(timeIntervalSinceNow: 5)
            )

            // A recolor keeps the identity, so a list row is updated in place,
            // and breaks equality, so observers are told.
            let recolored = ThemeInfo(name: "unit-identity", path: path, bundled: false)
            #expect(recolored != first)
            #expect(recolored.id == first.id)
        }
    }

    @Test func themeInfoStaysEqualWhenTheFileIsSavedWithoutAColorChange() throws {
        try withCleanPreviewCache {
            let contents = """
            background = #101820
            foreground = #F8F9FA
            cursor-color = #FFB703
            palette = 1=#ff0000
            """
            let path = try makeTempThemeFile(contents: contents)
            defer { try? FileManager.default.removeItem(atPath: path) }

            let first = ThemeInfo(name: "unit-touched", path: path, bundled: false)
            try rewriteThemeFile(at: path, contents: contents, modificationDate: Date(timeIntervalSinceNow: 5))
            let resaved = ThemeInfo(name: "unit-touched", path: path, bundled: false)

            // The file was parsed again, and the result draws the same, so no
            // observer republishes.
            #expect(ThemeInfo._testPreviewParseCount(for: path) == 2)
            #expect(resaved == first)
            #expect(resaved.hashValue == first.hashValue)
        }
    }

    @Test func studioPaletteFollowsAnInPlaceRecolor() throws {
        try withCleanPreviewCache {
            let path = try makeTempThemeFile(contents: """
            background = #101820
            palette = 1=#ff0000
            """)
            defer { try? FileManager.default.removeItem(atPath: path) }

            let first = SettingsStudioTheme(theme: ThemeInfo(name: "unit-palette", path: path, bundled: false))
            #expect(rgb(first.palette[0]) == [255, 0, 0])

            try rewriteThemeFile(
                at: path,
                contents: """
                background = #101820
                palette = 1=#00ff00
                """,
                modificationDate: Date(timeIntervalSinceNow: 5)
            )

            let second = SettingsStudioTheme(theme: ThemeInfo(name: "unit-palette", path: path, bundled: false))
            #expect(rgb(second.palette[0]) == [0, 255, 0])
            #expect(second != first)
        }
    }

    private func rgb(_ color: Color) -> [Int] {
        guard let resolved = NSColor(color).usingColorSpace(.sRGB) else { return [] }
        return [resolved.redComponent, resolved.greenComponent, resolved.blueComponent]
            .map { Int(($0 * 255).rounded()) }
    }

    private func withCleanPreviewCache(_ operation: () throws -> Void) rethrows {
        ThemeInfo._testResetPreviewCache()
        defer { ThemeInfo._testResetPreviewCache() }
        try operation()
    }

    private func makeTempThemeFile(contents: String) throws -> String {
        let path = "\(NSTemporaryDirectory())/theme-preview-cache-\(UUID().uuidString).yentheme"
        try contents.write(toFile: path, atomically: true, encoding: .utf8)
        return path
    }

    private func rewriteThemeFile(
        at path: String,
        contents: String,
        modificationDate: Date
    ) throws {
        try contents.write(toFile: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.modificationDate: modificationDate], ofItemAtPath: path)
    }
}
