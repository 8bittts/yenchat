import AppKit
import SwiftUI
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsThemeStateTests {
    @Test func theDockListsTheWholeCatalogAndIgnoresOtherSettings() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Neon Theme.yen")
        try settings.writeTheme("Curated Theme.yen")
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

    @Test func anAsyncReloadShowsTheOldListUntilTheNewOneArrives() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Baseline Theme.yen")
        controller.loadThemes()
        #expect(controller.availableThemes.map(\.name) == ["Baseline Theme"])
        #expect(!controller.isThemeCatalogLoading)

        try settings.writeTheme("Fresh Theme.yen")
        let dock = SettingsObservationProbe { _ = controller.isThemeCatalogLoading }
        controller.loadThemesAsync()

        #expect(dock.wasTold)
        #expect(controller.isThemeCatalogLoading)
        #expect(controller.availableThemes.map(\.name) == ["Baseline Theme"])

        controller.loadThemes()

        #expect(!controller.isThemeCatalogLoading)
        #expect(controller.availableThemes.map(\.name) == ["Baseline Theme", "Fresh Theme"])
    }

    /// Same name, same path, same byte count: only the colors change.
    @Test func aThemeRecoloredInPlaceReachesTheDockAndTheMatchThemeBorder() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Curated Theme.yen", background: "#101820", cursor: "#FFB703")
        controller.selectedTheme = "Curated Theme"
        controller.windowBorderColorMode = .matchTheme
        controller.loadThemes()

        let before = try #require(controller.availableThemes.first)
        #expect(rgb(before.backgroundColor) == [16, 24, 32])
        // The focused border starts at the theme's cursor color.
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [255, 183, 3])
        let dock = SettingsObservationProbe { _ = controller.availableThemes }
        let border = SettingsObservationProbe { _ = controller.windowBorderFocusedGradient }

        try settings.writeTheme("Curated Theme.yen", background: "#F5E0DC", cursor: "#22CC88")
        controller.loadThemes()

        #expect(dock.wasTold)
        #expect(border.wasTold)
        let after = try #require(controller.availableThemes.first)
        #expect(after.id == before.id)
        #expect(rgb(after.backgroundColor) == [245, 224, 220])
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [34, 204, 136])
    }

    @Test func matchThemeBorderFollowsTheSelectedThemeUntilItsFileIsGone() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Store Theme A.yen", cursor: "#5BC0EB")
        let themeB = try settings.writeTheme("Store Theme B.yen", cursor: "#FF6A3D")
        controller.selectedTheme = "Store Theme A"
        controller.windowBorderColorMode = .matchTheme
        controller.loadThemes()
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [91, 192, 235])

        let selection = SettingsObservationProbe {
            _ = controller.windowBorderFocusedGradient
            _ = controller.windowBorderMatchThemeStatusMessage
        }
        controller.selectedTheme = "Store Theme B"
        #expect(selection.wasTold)
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [255, 106, 61])
        #expect(controller.windowBorderMatchThemeStatusMessage.contains("Store Theme B"))
        #expect(!controller.windowBorderMatchThemeUsesManualFallback)

        let fallback = SettingsObservationProbe { _ = controller.windowBorderMatchThemeUsesManualFallback }
        try FileManager.default.removeItem(at: themeB)
        controller.loadThemes()
        #expect(fallback.wasTold)
        #expect(controller.windowBorderMatchThemeUsesManualFallback)
        #expect(
            controller.windowBorderMatchThemeStatusMessage
                == "Theme \"Store Theme B\" unavailable; using Manual palettes."
        )
    }
}
