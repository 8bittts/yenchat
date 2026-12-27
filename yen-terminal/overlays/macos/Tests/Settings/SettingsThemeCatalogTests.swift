import Foundation
import Testing
@testable import YEN

/// The theme a reset selects from the catalog this controller has loaded.
@MainActor
func resetThemeSelection(_ controller: SettingsController) -> String {
    SettingsThemeCatalog.resolveThemeInfo(
        named: ThemeConfigRepair.defaultThemeName,
        in: controller.themeCatalog.currentSnapshot()
    )?.configReference ?? ""
}

@MainActor
@Suite(.serialized)
struct SettingsThemeCatalogTests {
    private let clicked = ThemeInfo(name: "Clicked Theme", path: "/tmp/clicked.yen")

    @Test func aThemeNoFileHasCausesNoMoreFolderScans() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        SettingsThemeCatalog._testResetMetrics()
        controller.selectedTheme = "Missing Theme"
        for _ in 0..<3 {
            controller.refreshResolvedActiveThemeInfoForTesting()
        }

        #expect(controller.windowBorderResolvedThemeName == nil)
        #expect(SettingsThemeCatalog._testDirectoryScanCount == 0)
    }

    @Test func theCatalogPrefersUserThemesAndListsOnlyCuratedBundledOnes() throws {
        let settings = try SettingsSandbox(curatedThemes: ["shared-name", "curated-only", "yen"])
        defer { settings.end() }
        let userOverride = try settings.writeTheme("Shared Name.yen")
        for name in ["Shared Name", "Curated Only", "YEN", "Non Curated"] {
            try settings.writeTheme(name, bundled: true)
        }

        SettingsThemeCatalog._testResetMetrics()
        let snapshot = SettingsThemeCatalog.buildSnapshot(from: settings.themePaths)

        #expect(SettingsThemeCatalog._testDirectoryScanCount == 2)
        #expect(
            SettingsThemeCatalog.resolveThemeInfo(named: "Shared Name", in: snapshot)?.path == userOverride.path
        )
        // The bundle holds every Ghostty theme: the picker hides one outside the
        // curated list, and a config that names it still gets its colors.
        #expect(SettingsThemeCatalog.resolveThemeInfo(named: "Non Curated", in: snapshot)?.name == "Non Curated")
        // YEN is always first; the others keep the order of the curated list.
        #expect(snapshot.visibleThemes.map(\.name) == ["YEN", "Shared Name", "Curated Only"])
    }

    /// Settings writes Light or Dark beside the name, also for a theme the user wrote.
    @Test func aThemeIsLightWhenItsBackgroundIs() throws {
        let settings = try SettingsSandbox(curatedThemes: ["paper"])
        defer { settings.end() }
        try settings.writeTheme("Paper", background: "#FAF4ED", bundled: true)
        try settings.writeTheme("My Day.yen", background: "#FFFFFF")
        try settings.writeTheme("My Night.yen", background: "#101820")

        let themes = SettingsThemeCatalog.buildSnapshot(from: settings.themePaths).visibleThemes

        #expect(themes.map(\.name) == ["Paper", "My Day", "My Night"])
        #expect(themes.map { SettingsStudioTheme(theme: $0).isLight } == [true, true, false])
    }

    @Test func aThemeFileAddedWhileTheAppRunsResolves() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        try settings.writeTheme("Fresh User.yen")
        controller.selectedTheme = "Fresh User"
        controller.refreshResolvedActiveThemeInfoForTesting()

        #expect(controller.windowBorderResolvedThemeName == "Fresh User")
    }

    @Test(arguments: [
        ("Curated Theme", true),
        ("\"Curated Theme.yen\"", true),
        ("Curated Theme.yentheme", true),
        ("curated-theme", true),
        ("CURATED_THEME", true),
        ("Another Theme", false),
        ("", false),
    ])
    func aConfigNameMatchesItsCatalogTheme(name: String, matches: Bool) {
        #expect(
            SettingsController.themeSelectionMatches(selectedTheme: name, catalogThemeName: "Curated Theme")
                == matches
        )
    }

    @Test func themeGalleryApplyDebounceCommitsOnlyTheLastSelection() throws {
        let settings = try SettingsSandbox(
            config: "theme = Baseline\nbackground = #111111\nforeground = #eeeeee\n"
        )
        defer { settings.end() }
        let controller = settings.controller

        controller.applyTheme(ThemeInfo(name: "First Theme", path: "/tmp/first.yen"))
        controller.applyTheme(clicked)
        #expect(controller._testHasPendingThemeSelectionCommit)
        controller.commitPendingThemeSelectionForTesting()

        #expect(controller.selectedTheme == "Clicked Theme")
        // The theme's own colors apply, so the config's explicit ones go.
        #expect(try settings.config.trimmingCharacters(in: .newlines) == "theme = Clicked Theme")
    }

    /// The engine opens `<themes dir>/<theme value>` verbatim. A user theme saved
    /// as `Name.yen` showed in the picker as `Name`, and applying it wrote
    /// `theme = Name`, which the engine reports as not found.
    @Test func userThemeSavedWithSuffixAppliesTheFileNameTheEngineResolves() throws {
        let settings = try SettingsSandbox(config: "theme = Baseline\n", curatedThemes: ["bundled-theme"])
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Suffixed User.yen")
        try settings.writeTheme("Bundled Theme", bundled: true)
        controller.loadThemes()

        let suffixed = try #require(controller.availableThemes.first { $0.name == "Suffixed User" })
        let bundled = try #require(controller.availableThemes.first { $0.name == "Bundled Theme" })
        #expect(suffixed.configReference == "Suffixed User.yen")
        #expect(bundled.configReference == "Bundled Theme")

        controller.applyTheme(suffixed)
        controller.commitPendingThemeSelectionForTesting()

        #expect(try settings.config.contains("theme = Suffixed User.yen"))
        // Match Theme still resolves the suffixed reference to its tile.
        controller.refreshResolvedActiveThemeInfoForTesting()
        #expect(controller.windowBorderResolvedThemeName == "Suffixed User")
    }

    /// The write reads the controller's selection when the debounce ends. A
    /// reload inside that window re-read `theme` from disk into the controller,
    /// so the write became a no-op and the click was dropped.
    @Test func pendingThemeClickSurvivesAConfigReloadInsideTheDebounce() throws {
        let settings = try SettingsSandbox(config: "theme = Baseline\n")
        defer { settings.end() }
        let controller = settings.controller

        controller.applyTheme(clicked)
        try settings.editOutside("theme = Baseline\n")
        #expect(controller.selectedTheme == "Baseline")
        #expect(controller._testHasPendingThemeSelectionCommit)

        controller.commitPendingThemeSelectionForTesting()

        #expect(controller.selectedTheme == "Clicked Theme")
        #expect(try settings.config.contains("theme = Clicked Theme"))
    }

    @Test func aResetSkipsAnUnreadableDefaultEvenAfterTheCatalogHasLoaded() throws {
        let settings = try SettingsSandbox(config: "theme = Old\n", curatedThemes: ["yen"])
        defer { settings.end() }
        let controller = settings.controller
        let bundled = try settings.writeTheme("YEN", bundled: true)
        let user = try settings.writeTheme("YEN")
        let files = FileManager.default
        controller.loadThemes()
        try files.setAttributes([.posixPermissions: 0], ofItemAtPath: user.path)

        controller.resetAllSettingsToDefaultsForTesting()
        #expect(controller.selectedTheme.isEmpty)
        #expect(try SettingsController.extractThemeName(from: settings.config).isEmpty)

        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: user.path)
        try files.removeItem(at: user)
        try files.createDirectory(at: user, withIntermediateDirectories: false)
        controller.loadThemes()
        controller.resetAllSettingsToDefaultsForTesting()
        #expect(controller.selectedTheme.isEmpty)
        #expect(try SettingsController.extractThemeName(from: settings.config).isEmpty)

        try files.removeItem(at: user)
        #expect(files.fileExists(atPath: bundled.path))
        controller.loadThemes()
        controller.resetAllSettingsToDefaultsForTesting()
        #expect(controller.selectedTheme == "YEN")
        #expect(try SettingsController.extractThemeName(from: settings.config) == "YEN")
    }

    /// The reset runs after the click, so it is the later intent. It names the
    /// default theme: a removed `theme` key left the terminal on the engine's
    /// built-in colors with no tile selected.
    @Test func aResetSelectsTheDefaultThemeOverAPendingClick() throws {
        let settings = try SettingsSandbox(
            config: "theme = Other Theme\nbackground = #111111\n", curatedThemes: ["yen", "other-theme"]
        )
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("YEN", bundled: true)
        try settings.writeTheme("Other Theme", bundled: true)
        controller.loadThemes()

        controller.applyTheme(clicked)
        #expect(controller._testHasPendingThemeSelectionCommit)
        controller.resetAllSettingsToDefaultsForTesting()

        #expect(!controller._testHasPendingThemeSelectionCommit)
        #expect(controller.selectedTheme == "YEN")
        let saved = try settings.config
        #expect(saved.contains("theme = YEN"))
        #expect(!saved.contains("Clicked Theme"))
        #expect(!saved.contains("Other Theme"))
        #expect(!saved.contains("background ="))
    }

    @Test func themeGalleryApplyFailureRestoresDiskSelectionAndShowsErrorStatus() throws {
        let settings = try SettingsSandbox(config: "theme = Baseline\n")
        defer { settings.end() }
        let controller = settings.controller

        try settings.lockFolder()
        controller.applyTheme(clicked)
        #expect(controller._testHasPendingThemeSelectionCommit)
        controller.commitPendingThemeSelectionForTesting()

        #expect(controller.selectedTheme == "Baseline")
        #expect(try settings.config == "theme = Baseline\n")
        #expect(controller.statusMessage.hasPrefix("Apply failed:"))
        #expect(controller.statusSeverity == .error)
    }
}
