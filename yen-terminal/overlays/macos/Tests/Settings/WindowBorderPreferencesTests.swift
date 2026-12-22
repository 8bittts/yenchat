import AppKit
import SwiftUI
import Testing
@testable import YEN

@MainActor
struct WindowBorderPreferencesTests {
    // MARK: - Values

    @Test func widthAndRadiusSnapToAStepInsideTheirRange() {
        let widths: [Double: Double] = [-99: 1, 3.5: 3.5, 6.3: 6.5, 999: 8, .infinity: 2]
        for (value, expected) in widths {
            #expect(WindowBorderPreferences.normalizedWidth(value) == expected, "\(value)")
        }
        let radii: [Double: Double] = [-1: 1, 12: 12, 12.6: 13, 999: 24, .infinity: 10]
        for (value, expected) in radii {
            #expect(WindowBorderPreferences.normalizedRadius(value) == expected, "\(value)")
        }
    }

    @Test func auraColorIsStoredAsCapitalHexAndFallsBackWhenItIsNotAColor() {
        #expect(WindowBorderPreferences.normalizedAuraColorHex("#22c55e") == "#22C55E")
        #expect(WindowBorderPreferences.normalizedAuraColorHex("0ea5e9") == "#0EA5E9")
        #expect(WindowBorderPreferences.normalizedAuraColorHex(" #6366F1 ") == "#6366F1")
        for invalid in ["", "#12345", "#1234567", "#GGGGGG", "orange"] {
            #expect(WindowBorderPreferences.normalizedAuraColorHex(invalid) == "#FF5100")
        }

        #expect(WindowBorderPreferences.auraColorHex(from: Color(red: 0, green: 0.5, blue: 1)) == "#0080FF")
        #expect(WindowBorderPreferences.auraColorHex(from: Color(red: 1, green: 1, blue: 1, opacity: 0.2)) == "#FFFFFF")
    }

    @Test func theBorderAndItsEffectsAreOffByDefault() {
        let state = WindowBorderPreferences.defaultState
        #expect(!state.enabled)
        #expect(!state.effects.sparkEnabled)
        #expect(!state.effects.auraEnabled)
        #expect(state.effects.auraColorHex == "#FF5100")
    }

    // MARK: - Settings

    private func borderState(_ controller: SettingsController) -> WindowBorderPreferenceState {
        WindowBorderPreferenceState(
            enabled: controller.windowBorderEnabled,
            scope: controller.windowBorderScope,
            width: controller.windowBorderWidth,
            radius: controller.windowBorderRadius,
            colorMode: controller.windowBorderColorMode,
            focusedPalette: controller.windowBorderFocusedPalette,
            unfocusedPalette: controller.windowBorderUnfocusedPalette,
            effects: controller.windowBorderEffects
        )
    }

    @Test func everyBorderSettingIsStoredWhenItChangesAndReadBack() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        #expect(borderState(controller) == WindowBorderPreferences.defaultState)

        controller.windowBorderEnabled = true
        controller.windowBorderScope = .focusedSplit
        controller.windowBorderWidth = 6.3
        controller.windowBorderRadius = 99
        controller.windowBorderColorMode = .matchTheme
        controller.windowBorderFocusedPalette = .aurora
        controller.windowBorderUnfocusedPalette = .ocean
        controller.windowBorderSparkEnabled = true
        controller.windowBorderAuraEnabled = true
        controller.windowBorderAuraColorHex = "#22c55e"
        controller.windowBorderAuraPulse = .fast
        controller.windowBorderSparkSpeed = .superFast

        let changed = WindowBorderPreferenceState(
            enabled: true, scope: .focusedSplit, width: 6.5, radius: 24,
            colorMode: .matchTheme, focusedPalette: .aurora, unfocusedPalette: .ocean,
            effects: WindowBorderEffects(
                sparkEnabled: true, auraEnabled: true, auraColorHex: "#22C55E",
                auraPulse: .fast, sparkSpeed: .superFast
            )
        )
        #expect(borderState(controller) == changed)
        #expect(WindowBorderPreferences.state() == changed)

        WindowBorderPreferences.store(WindowBorderPreferences.defaultState)
        controller.loadWindowBorderPreferences()
        #expect(borderState(controller) == WindowBorderPreferences.defaultState)
    }

    @Test func theQuickActionsToggleTheBorderAndCycleOnlyManualPalettes() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        controller.toggleWindowBorderEnabled()
        #expect(controller.windowBorderEnabled)
        controller.toggleWindowBorderScope()
        #expect(controller.windowBorderScope == .focusedSplit)
        controller.toggleWindowBorderScope()
        #expect(controller.windowBorderScope == .window)

        controller.windowBorderFocusedPalette = .sunrise
        controller.windowBorderUnfocusedPalette = .graphite
        #expect(controller.cycleWindowBorderFocusedPalette())
        #expect(controller.windowBorderFocusedPalette == .ember)
        #expect(controller.cycleWindowBorderUnfocusedPalette())
        #expect(controller.windowBorderUnfocusedPalette == .sunrise)

        controller.windowBorderColorMode = .matchTheme
        #expect(!controller.cycleWindowBorderFocusedPalette())
        #expect(!controller.cycleWindowBorderUnfocusedPalette())
        #expect(controller.windowBorderFocusedPalette == .ember)
        #expect(controller.windowBorderUnfocusedPalette == .sunrise)
    }

    @Test(arguments: [false, true])
    func aConfigReloadRecolorsTheMatchThemeBorder(settingsIsVisible: Bool) throws {
        let settings = try SettingsSandbox(config: "theme = First\n")
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("First.yen", cursor: "#5BC0EB")
        try settings.writeTheme("Second.yen", cursor: "#FF6A3D")
        controller.windowBorderColorMode = .matchTheme
        if settingsIsVisible {
            controller.show(pane: .general)
            settings.waitForRefresh()
        }
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [91, 192, 235])

        try settings.editOutside("theme = Second\n")
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [255, 106, 61])

        // The theme file is saved in place, so neither its name nor its folder changes.
        try settings.writeTheme("Second.yen", cursor: "#F65A83")
        try settings.editOutside("theme = Second\n")
        #expect(rgb(controller.windowBorderFocusedGradient.startColor) == [246, 90, 131])
    }

    // MARK: - Gradients

    @Test func gradientsAreEqualWhenTheyDrawTheSameColors() throws {
        let blue = try #require(Color(hex: "#3366FF"))
        let drawnAlike = WindowBorderGradient(startColor: blue, endColor: .white)
        #expect(drawnAlike == WindowBorderGradient(
            startColor: Color(red: 0.2, green: 0.4, blue: 1), endColor: Color(red: 1, green: 1, blue: 1)
        ))
        #expect(drawnAlike != WindowBorderGradient(startColor: .white, endColor: .white))
        #expect(drawnAlike != WindowBorderGradient(startColor: blue, endColor: blue))
        #expect(drawnAlike != WindowBorderGradient(startColor: blue.opacity(0.5), endColor: .white))
    }

    @Test func theContrastRatioIsTheOneOfWCAG() {
        let ratio = WindowBorderGradientResolver.contrastRatio
        #expect(abs(ratio(.white, .black) - 21) < 0.01)
        #expect(abs(ratio(.white, NSColor(srgbRed: 119 / 255, green: 119 / 255, blue: 119 / 255, alpha: 1)) - 4.48) < 0.01)
        // Half-clear white draws as #808080 on black.
        #expect(abs(ratio(NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.5), .black) - 5.28) < 0.01)
    }

    @Test(arguments: [
        (["#101820", "#22CC88", "#FF3B30"], true),
        // Text and cursor that hardly show on the background.
        (["#121212", "#151515", "#171717"], false),
        // Text and cursor of one color.
        (["#121214", "#AF9A91", "#AF9A91"], false),
    ])
    func aMatchThemeBorderShowsOnTheThemeBackground(colors: [String], endsInTheTextColor: Bool) throws {
        let path = NSTemporaryDirectory() + "window-border-theme-\(UUID().uuidString)"
        try "background = \(colors[0])\nforeground = \(colors[1])\ncursor-color = \(colors[2])\n"
            .write(toFile: path, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(atPath: path) }
        let theme = ThemeInfo(name: "unit-theme", path: path)
        let background = NSColor(theme.backgroundColor)
        func gradient(_ isFocused: Bool, _ mode: WindowBorderColorMode) -> WindowBorderGradient {
            WindowBorderGradientResolver.gradient(
                isFocused: isFocused, colorMode: mode, activeThemeInfo: theme,
                focusedPalette: .ocean, unfocusedPalette: .graphite
            )
        }
        func contrast(_ color: Color) -> Double {
            WindowBorderGradientResolver.contrastRatio(of: NSColor(color), against: background)
        }

        let focused = gradient(true, .matchTheme)
        #expect(rgb(focused.startColor) == rgb(theme.cursorColor))
        #expect((rgb(focused.endColor) == rgb(theme.foregroundColor)) == endsInTheTextColor)
        #expect(contrast(focused.endColor) >= 1.8)
        let distance = zip(rgb(focused.startColor), rgb(focused.endColor)).map { abs($0 - $1) }.max() ?? 0
        #expect(distance >= 35)

        let unfocused = gradient(false, .matchTheme)
        #expect(contrast(unfocused.startColor) >= 1.2)
        #expect(contrast(unfocused.endColor) >= 1.2)
        #expect(NSColor(unfocused.endColor).alphaComponent < 1)

        // Manual palettes do not depend on the theme.
        #expect(rgb(gradient(true, .manual).startColor) == [14, 165, 233])
        #expect(rgb(gradient(false, .manual).startColor) == [107, 114, 128])
    }
}
