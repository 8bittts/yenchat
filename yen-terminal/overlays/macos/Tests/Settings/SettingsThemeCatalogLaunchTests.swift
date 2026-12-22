import Foundation
import Testing
@testable import YEN

/// The first window and a config reload read no theme folder while Settings is
/// closed; the first open builds the catalog once and shows it.
@MainActor
@Suite(.serialized)
struct SettingsThemeCatalogLaunchTests {
    @Test func aClosedSettingsListsNoThemeFolderAndTheFirstOpenBuildsTheCatalogOnce() async throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        try settings.writeTheme("Launch Theme.yen")
        settings.forgetThemes()
        SettingsThemeCatalog._testResetMetrics()

        // What the first window and a config reload do with Settings closed.
        controller.loadConfigForTesting()
        try settings.editOutside("theme = Launch Theme\n")
        // A load it started would be a main-actor task, so let those run.
        try await Task.sleep(for: .milliseconds(20))

        #expect(controller.selectedTheme == "Launch Theme")
        #expect(SettingsThemeCatalog._testSnapshotBuildCount == 0)
        #expect(SettingsThemeCatalog._testDirectoryScanCount == 0)
        #expect(controller.availableThemes.isEmpty)

        controller.show(pane: .appearance)
        #expect(controller.isThemeCatalogLoading)
        try await waitUntil { !controller.isThemeCatalogLoading && !controller.availableThemes.isEmpty }

        #expect(controller.availableThemes.map(\.name) == ["Launch Theme"])
        #expect(SettingsThemeCatalog._testSnapshotBuildCount == 1)
    }
}
