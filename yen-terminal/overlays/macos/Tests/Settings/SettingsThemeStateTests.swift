import AppKit
import Foundation
import SwiftUI
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsThemeStateTests {
    /// Points the controller at a scratch catalog and restores it afterwards.
    private func withThemeCatalog(
        _ operation: (SettingsController, ThemeCatalogFixture) throws -> Void
    ) throws {
        let controller = SettingsController.shared
        let originalSelectedTheme = controller.selectedTheme
        let originalColorMode = controller.windowBorderColorMode
        let fixture = try makeThemeCatalogFixture()
        defer {
            controller.windowBorderColorMode = originalColorMode
            controller.selectedTheme = originalSelectedTheme
            controller._testClearThemeCatalogPaths()
            controller.loadThemes()
            try? FileManager.default.removeItem(at: fixture.root)
        }
        controller._testSetThemeCatalogPaths(
            userThemesDirectory: fixture.userDirectory.path,
            themesDirectory: fixture.bundledDirectory.path,
            bundledThemeManifestPath: fixture.manifestPath.path,
            bundledThemeTagsPath: fixture.tagsPath.path
        )
        try operation(controller, fixture)
    }

    @Test func theDockListsTheWholeCatalogAndIgnoresOtherSettings() throws {
        try withThemeCatalog { controller, fixture in
            let originalRecording = controller.keyboardRecordingActive
            defer { controller.keyboardRecordingActive = originalRecording }
            _ = try writeTheme(named: "Neon Theme", to: fixture.userDirectory)
            _ = try writeTheme(named: "Curated Theme", to: fixture.userDirectory)
            controller.selectedTheme = "Curated Theme"
            controller.loadThemes()

            #expect(controller.availableThemes.map(\.name) == ["Curated Theme", "Neon Theme"])

            // A change on another pane does not redraw the dock.
            let dock = SettingsObservationProbe {
                _ = controller.availableThemes
                _ = controller.selectedTheme
                _ = controller.isThemeCatalogLoading
            }
            controller.keyboardRecordingActive.toggle()
            #expect(!dock.wasTold)

            controller.selectedTheme = "Neon Theme"
            #expect(dock.wasTold)
        }
    }

    @Test func anAsyncReloadShowsTheOldListUntilTheNewOneArrives() throws {
        try withThemeCatalog { controller, fixture in
            _ = try writeTheme(named: "Baseline Theme", to: fixture.userDirectory)
            controller.loadThemes()
            #expect(controller.availableThemes.count == 1)
            #expect(!controller.isThemeCatalogLoading)

            _ = try writeTheme(named: "Fresh Theme", to: fixture.userDirectory)
            let dock = SettingsObservationProbe { _ = controller.isThemeCatalogLoading }
            controller.loadThemesAsync()

            #expect(dock.wasTold)
            #expect(controller.isThemeCatalogLoading)
            #expect(controller.availableThemes.count == 1)

            controller.loadThemes()

            #expect(!controller.isThemeCatalogLoading)
            #expect(controller.availableThemes.map(\.name) == ["Baseline Theme", "Fresh Theme"])
        }
    }

    @Test func aThemeRecoloredInPlaceReachesTheDock() throws {
        try withThemeCatalog { controller, fixture in
            let path = try writeTheme(named: "Curated Theme", to: fixture.userDirectory)
            controller.selectedTheme = "Curated Theme"
            controller.loadThemes()

            let before = try #require(controller.availableThemes.first)
            #expect(rgb(before.backgroundColor) == [16, 24, 32])
            let dock = SettingsObservationProbe { _ = controller.availableThemes }

            // Same name, same path, same byte count: only the colors change.
            try recolorTheme(at: path, background: "#F5E0DC")
            controller.loadThemes()

            let after = try #require(controller.availableThemes.first)
            #expect(dock.wasTold)
            #expect(rgb(after.backgroundColor) == [245, 224, 220])
            #expect(after.id == before.id)
        }
    }

    @Test func matchThemeBorderFollowsAnInPlaceRecolorOfTheActiveTheme() throws {
        try withThemeCatalog { controller, fixture in
            let path = try writeTheme(named: "Curated Theme", to: fixture.userDirectory)
            controller.selectedTheme = "Curated Theme"
            controller.windowBorderColorMode = .matchTheme
            controller.loadThemes()

            // The focused border starts at the theme's cursor color.
            #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [255, 183, 3])
            let preview = SettingsObservationProbe { _ = controller.windowBorderFocusedGradient }

            try recolorTheme(at: path, cursor: "#22CC88")
            controller.loadThemes()

            #expect(preview.wasTold)
            #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [34, 204, 136])
        }
    }

    @Test func matchThemeBorderFollowsTheSelectedTheme() throws {
        try withThemeCatalog { controller, fixture in
            _ = try writeTheme(named: "Store Theme A", to: fixture.userDirectory, cursor: "#5BC0EB")
            _ = try writeTheme(named: "Store Theme B", to: fixture.userDirectory, cursor: "#FF6A3D")
            controller.selectedTheme = "Store Theme A"
            controller.windowBorderColorMode = .matchTheme
            controller.loadThemes()

            let baselineGradient = controller.windowBorderFocusedGradient
            let appearance = SettingsObservationProbe {
                _ = controller.windowBorderFocusedGradient
                _ = controller.windowBorderMatchThemeStatusMessage
            }

            controller.selectedTheme = "Store Theme B"

            #expect(appearance.wasTold)
            #expect(controller.windowBorderMatchThemeStatusMessage.contains("Store Theme B"))
            #expect(!controller.windowBorderMatchThemeUsesManualFallback)
            #expect(controller.windowBorderFocusedGradient != baselineGradient)
        }
    }

    @Test func matchThemeFallsBackToManualWhenTheThemeFileIsGone() throws {
        try withThemeCatalog { controller, fixture in
            let path = try writeTheme(named: "Store Theme A", to: fixture.userDirectory)
            controller.selectedTheme = "Store Theme A"
            controller.windowBorderColorMode = .matchTheme
            controller.loadThemes()
            #expect(!controller.windowBorderMatchThemeUsesManualFallback)
            let appearance = SettingsObservationProbe {
                _ = controller.windowBorderMatchThemeUsesManualFallback
            }

            try FileManager.default.removeItem(atPath: path)
            controller.loadThemes()

            #expect(appearance.wasTold)
            #expect(controller.windowBorderMatchThemeUsesManualFallback)
            #expect(
                controller.windowBorderMatchThemeStatusMessage
                    == "Theme \"Store Theme A\" unavailable; using Manual palettes."
            )
        }
    }

    private func makeThemeCatalogFixture(
        manifest: [String] = [],
        tags: [String: [String]] = [:]
    ) throws -> ThemeCatalogFixture {
        let root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("yen-theme-store-\(UUID().uuidString)", isDirectory: true)
        let userDirectory = root.appendingPathComponent("user", isDirectory: true)
        let bundledDirectory = root.appendingPathComponent("bundled", isDirectory: true)
        let manifestPath = root.appendingPathComponent("theme-curated-manifest.txt")
        let tagsPath = root.appendingPathComponent("theme-curated-tags.txt")

        try FileManager.default.createDirectory(at: userDirectory, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: bundledDirectory, withIntermediateDirectories: true)
        try manifest.joined(separator: "\n").write(to: manifestPath, atomically: true, encoding: .utf8)
        let tagLines = tags.map { key, value in
            "\(key)|\(value.joined(separator: ","))"
        }.sorted()
        try tagLines.joined(separator: "\n").write(to: tagsPath, atomically: true, encoding: .utf8)

        return ThemeCatalogFixture(
            root: root,
            userDirectory: userDirectory,
            bundledDirectory: bundledDirectory,
            manifestPath: manifestPath,
            tagsPath: tagsPath
        )
    }

    @discardableResult
    private func writeTheme(
        named name: String,
        to directory: URL,
        cursor: String = "#FFB703"
    ) throws -> String {
        let path = directory.appendingPathComponent("\(name).yen").path
        try defaultThemeContents(cursor: cursor).write(toFile: path, atomically: true, encoding: .utf8)
        return path
    }

    private func defaultThemeContents(
        background: String = "#101820",
        cursor: String = "#FFB703"
    ) -> String {
        [
            "background = \(background)",
            "foreground = #F8F9FA",
            "cursor-color = \(cursor)",
        ].joined(separator: "\n")
    }

    /// Rewrites a theme file in place, the way an editor saves it: the name,
    /// the path and the byte count stay the same.
    private func recolorTheme(
        at path: String,
        background: String = "#101820",
        cursor: String = "#FFB703"
    ) throws {
        try defaultThemeContents(background: background, cursor: cursor)
            .write(toFile: path, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes(
            [.modificationDate: Date(timeIntervalSinceNow: 5)],
            ofItemAtPath: path
        )
    }

    private func rgb(_ color: Color) -> [Int] {
        guard let resolved = NSColor(color).usingColorSpace(.sRGB) else { return [] }
        return [resolved.redComponent, resolved.greenComponent, resolved.blueComponent]
            .map { Int(($0 * 255).rounded()) }
    }
}

private struct ThemeCatalogFixture {
    let root: URL
    let userDirectory: URL
    let bundledDirectory: URL
    let manifestPath: URL
    let tagsPath: URL
}
