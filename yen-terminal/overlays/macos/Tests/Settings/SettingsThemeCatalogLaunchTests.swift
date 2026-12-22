import AppKit
import Foundation
import Testing
@testable import YEN

/// The first window and a config reload read no theme folder while Settings is
/// closed; the first open builds the catalog once and shows it.
@MainActor
@Suite(.serialized)
struct SettingsThemeCatalogLaunchTests {
    @Test func aClosedSettingsListsNoThemeFolderAndTheFirstOpenBuildsTheCatalogOnce() async throws {
        let controller = SettingsController.shared
        let originalSelectedTheme = controller.selectedTheme
        let originalColorMode = controller.windowBorderColorMode
        let fixture = try makeFixture()
        defer {
            controller.hide()
            drainMainRunLoop()
            controller._testResetWindowState()
            controller.windowBorderColorMode = originalColorMode
            controller.selectedTheme = originalSelectedTheme
            controller._testClearThemeCatalogPaths()
            controller.loadThemes()
            SettingsThemeCatalog._testResetMetrics()
            try? FileManager.default.removeItem(at: fixture.root)
        }

        controller.hide()
        try await settle()
        controller.windowBorderColorMode = .manual
        controller._testSetThemeCatalogPaths(
            userThemesDirectory: fixture.userDirectory.path,
            themesDirectory: fixture.bundledDirectory.path
        )
        SettingsThemeCatalog._testResetMetrics()

        // What the first window and a config reload do with Settings closed.
        controller.loadConfigForTesting()
        controller.selectedTheme = "Launch Theme"
        NotificationCenter.default.post(name: .yenConfigDidReload, object: nil)
        try await settle()

        #expect(SettingsThemeCatalog._testSnapshotBuildCount == 0)
        #expect(SettingsThemeCatalog._testDirectoryScanCount == 0)
        #expect(controller.availableThemes.isEmpty)

        controller.show(pane: .appearance)
        #expect(controller.isThemeCatalogLoading)

        let deadline = Date().addingTimeInterval(10)
        while controller.isThemeCatalogLoading || controller.availableThemes.isEmpty, Date() < deadline {
            try await settle()
        }

        #expect(controller.availableThemes.map(\.name) == ["Launch Theme"])
        #expect(SettingsThemeCatalog._testSnapshotBuildCount == 1)
    }

    private func makeFixture() throws -> (root: URL, userDirectory: URL, bundledDirectory: URL) {
        let root = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("yen-theme-launch-\(UUID().uuidString)", isDirectory: true)
        let userDirectory = root.appendingPathComponent("user", isDirectory: true)
        let bundledDirectory = root.appendingPathComponent("bundled", isDirectory: true)
        try FileManager.default.createDirectory(at: userDirectory, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: bundledDirectory, withIntermediateDirectories: true)
        try [
            "background = #101820",
            "foreground = #F8F9FA",
            "cursor-color = #FFB703",
        ].joined(separator: "\n").write(
            to: userDirectory.appendingPathComponent("Launch Theme.yen"),
            atomically: true,
            encoding: .utf8
        )
        return (root, userDirectory, bundledDirectory)
    }

    /// Suspends, so main-actor tasks run. A nested run loop does not run them
    /// while this test holds the main actor.
    private func settle() async throws {
        try await Task.sleep(for: .milliseconds(20))
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
}
