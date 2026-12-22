import AppKit
import SwiftUI
import Testing
@testable import YEN

/// The Settings controller of the test host, on a temporary config file and temporary
/// theme folders, with no stored border or workspace preference. `end()` puts the
/// host's preferences back and removes the folder.
@MainActor
final class SettingsSandbox {
    private static let domain = Bundle.main.bundleIdentifier ?? "com.yenchat.yen.debug"

    let controller = SettingsController.shared
    let root: URL
    let configURL: URL
    let userThemes: URL
    let bundledThemes: URL
    let themePaths: ThemeCatalogPaths
    private let hostPreferences: [String: Any]
    private let hostDictation: (preview: Bool, translates: Bool, language: String, microphone: String)

    /// - Parameters:
    ///   - curatedThemes: The bundled themes the picker lists; the others only resolve by name.
    ///   - themeTags: Lines of the bundled tag file, `name|tag,tag`.
    init(config: String = "", curatedThemes: [String] = [], themeTags: [String] = []) throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-settings-\(UUID().uuidString)", isDirectory: true)
        configURL = root.appendingPathComponent("config.yen")
        userThemes = root.appendingPathComponent("user", isDirectory: true)
        bundledThemes = root.appendingPathComponent("bundled", isDirectory: true)
        let manifest = root.appendingPathComponent("curated.txt")
        let tags = root.appendingPathComponent("tags.txt")
        themePaths = ThemeCatalogPaths(
            userThemesDirectory: userThemes.path,
            themesDirectory: bundledThemes.path,
            bundledThemeManifestPath: manifest.path,
            bundledThemeTagsPath: tags.path
        )
        hostPreferences = Self.storedPreferences
        hostDictation = (
            controller.dictationLiveTranscriptPreviewEnabled,
            controller.translateOnDictateEnabled,
            controller.dictationTranslateTargetLanguageIdentifier,
            controller.dictationSelectedInputDeviceIdentifier
        )
        for folder in [userThemes, bundledThemes] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        try writeConfig(config)
        try Data(curatedThemes.joined(separator: "\n").utf8).write(to: manifest)
        try Data(themeTags.joined(separator: "\n").utf8).write(to: tags)

        closeSettings()
        for key in WindowBorderPreferences.table.keys + WorkspacePreferences.table.keys {
            UserDefaults.standard.removeObject(forKey: key)
        }
        SettingsController._testSetConfigPathOverride(configURL.path)
        forgetThemes()
        controller.loadThemes()
        readAgain()
    }

    func end() {
        closeSettings()
        SettingsController._testSetConfigPathOverride(nil)
        // A load still in flight ignores theme clicks in the next test; this one ends it.
        controller.loadThemes()
        controller._testClearThemeCatalogPaths()
        controller.dictationLiveTranscriptPreviewEnabled = hostDictation.preview
        if controller.translateOnDictateEnabled != hostDictation.translates {
            controller.translateOnDictateEnabled = hostDictation.translates
        }
        if controller.dictationTranslateTargetLanguageIdentifier != hostDictation.language {
            controller.dictationTranslateTargetLanguageIdentifier = hostDictation.language
        }
        controller.dictationSelectedInputDeviceIdentifier = hostDictation.microphone
        UserDefaults.standard.setPersistentDomain(hostPreferences, forName: Self.domain)
        readAgain()
        try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path)
        try? FileManager.default.removeItem(at: root)
    }

    /// The host's stored preferences, without the registered defaults.
    static var storedPreferences: [String: Any] {
        UserDefaults.standard.persistentDomain(forName: domain) ?? [:]
    }

    /// The config file as it is on disk.
    var config: String {
        get throws { try String(contentsOf: configURL, encoding: .utf8) }
    }

    func writeConfig(_ contents: String) throws {
        try contents.write(to: configURL, atomically: true, encoding: .utf8)
    }

    /// Changes the config file the way an editor does, and tells the app to reload it.
    func editOutside(_ contents: String) throws {
        try writeConfig(contents)
        NotificationCenter.default.post(name: .yenConfigDidReload, object: nil)
    }

    /// Writes a user theme, or saves it again in place: its folder keeps its date then.
    @discardableResult
    func writeTheme(
        _ fileName: String,
        background: String = "#101820",
        foreground: String = "#F8F9FA",
        cursor: String = "#FFB703",
        bundled: Bool = false
    ) throws -> URL {
        let url = (bundled ? bundledThemes : userThemes).appendingPathComponent(fileName)
        try """
        background = \(background)
        foreground = \(foreground)
        cursor-color = \(cursor)
        """.write(to: url, atomically: false, encoding: .utf8)
        return url
    }

    /// Puts the theme list back to its state at launch, when no folder was read.
    func forgetThemes() {
        controller._testSetThemeCatalogPaths(
            userThemesDirectory: themePaths.userThemesDirectory,
            themesDirectory: themePaths.themesDirectory,
            bundledThemeManifestPath: themePaths.bundledThemeManifestPath,
            bundledThemeTagsPath: themePaths.bundledThemeTagsPath
        )
    }

    /// Stores a tab sidebar choice and loads it, as a launch does.
    func loadSidebar(_ mode: TabSidebarPresentationMode, enabled: Bool = true, railOpen: Bool = true) {
        let defaults = UserDefaults.standard
        defaults.set(enabled, forKey: TabSidebarPreferences.enabledPreferenceKey)
        defaults.set(mode.rawValue, forKey: TabSidebarPreferences.presentationModePreferenceKey)
        defaults.set(railOpen, forKey: TabSidebarPreferences.persistentVisiblePreferenceKey)
        controller.loadWorkspacePreferences()
    }

    /// Makes every save fail, as a folder without write access does.
    func lockFolder() throws {
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: root.path)
    }

    /// Runs the refresh that fills an open window.
    func waitForRefresh() {
        let deadline = Date().addingTimeInterval(10)
        while controller._testHasShowRefreshTask, Date() < deadline {
            drainMainRunLoop()
        }
    }

    /// Closes the window, and drops its frame, its pane and every waiting job.
    private func closeSettings() {
        controller.flushPendingRealTimeConfigSyncForApplicationTermination()
        controller.hide()
        drainMainRunLoop()
        controller._testResetWindowState()
        TabSidebarController.shared.testingResetState()
        controller._testResetStatusState()
        controller.resetKeybindReloadStateForTesting()
        controller.selectedSettingsPane = .appearance
        controller.keybindEntries = []
    }

    private func readAgain() {
        controller.loadConfigForTesting()
        controller.loadWorkspacePreferences()
        controller.loadWindowBorderPreferences()
    }
}

/// Runs what waits on the main run loop. A main-actor task does not run in it
/// while the test holds the main actor; `waitUntil` lets those run.
@MainActor
func drainMainRunLoop(for duration: TimeInterval = 0.02) {
    RunLoop.main.run(until: Date().addingTimeInterval(duration))
}

/// Suspends until `condition` holds, and gives up after 10 seconds. The expectation
/// that follows then names what is missing.
@MainActor
func waitUntil(_ condition: () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(10)
    while !condition(), Date() < deadline {
        try await Task.sleep(for: .milliseconds(10))
    }
}

/// Waits until `count` stays the same for 800 ms. The engine titles a new pane after 500 ms.
@MainActor
func waitUntilSteady(_ count: () -> Int) async throws {
    var last: Int
    repeat {
        last = count()
        try await Task.sleep(for: .milliseconds(800))
    } while count() != last
}

/// A window that is never put on screen.
@MainActor
func offScreenWindow(title: String = "") -> NSWindow {
    let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.titled, .closable, .resizable],
        backing: .buffered,
        defer: false
    )
    window.isReleasedWhenClosed = false
    window.title = title
    return window
}

/// A terminal window that runs `sleep`. A shell would set its title and folder by itself.
@MainActor
func sleepingTerminal(in folder: URL = FileManager.default.temporaryDirectory) throws -> TerminalController {
    let app = try #require(NSApp.delegate as? AppDelegate)
    var config = YEN.SurfaceConfiguration()
    config.command = "/bin/sleep 60"
    config.workingDirectory = folder.path
    return TerminalController(app.yen, withBaseConfig: config)
}

@MainActor
func closeTerminal(_ terminal: TerminalController) {
    terminal.window?.close()
    drainMainRunLoop()
}

/// The red, green and blue of a color, from 0 through 255.
func rgb(_ color: Color) -> [Int] {
    guard let resolved = NSColor(color).usingColorSpace(.sRGB) else { return [] }
    return [resolved.redComponent, resolved.greenComponent, resolved.blueComponent]
        .map { Int(($0 * 255).rounded()) }
}
