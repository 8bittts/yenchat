import AppKit
import Foundation
import ServiceManagement
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsShellControlsTests {
    @Test func resetAllSettingsRestoresEveryGroupOfSettings() throws {
        try withIsolatedShellControlsContext { controller, _ in
            controller.selectedTheme = "Retro Theme"
            controller.backgroundOpacity = 0.45
            controller.windowBorderEnabled = true
            controller.windowBorderScope = .focusedSplit
            controller.windowBorderWidth = 6.5
            controller.windowBorderRadius = 18.0
            controller.windowBorderColorMode = .matchTheme
            controller.windowBorderFocusedPalette = .aurora
            controller.windowBorderUnfocusedPalette = .graphite
            controller.dictationLiveTranscriptPreviewEnabled = true
            controller.soundWhenFocused = false
            controller.bannerWhenFocused = true
            controller.keyboardRecordingActive = true
            controller.keybindEntries = []

            let theme = resetThemeSelection(controller)
            controller.resetAllSettingsToDefaultsForTesting()

            #expect(controller.selectedTheme == theme)
            #expect(controller.backgroundOpacity == 1.0)
            #expect(!controller.windowBorderEnabled)
            #expect(controller.windowBorderScope == .window)
            #expect(controller.windowBorderWidth == 2.0)
            #expect(controller.windowBorderRadius == 10.0)
            #expect(controller.windowBorderColorMode == .manual)
            #expect(controller.windowBorderFocusedPalette == .defaultFocused)
            #expect(controller.windowBorderUnfocusedPalette == .defaultUnfocused)
            #expect(!controller.dictationLiveTranscriptPreviewEnabled)
            #expect(!DictationPreviewPreferences.liveTranscriptEnabled)
            #expect(controller.soundWhenFocused)
            #expect(!controller.bannerWhenFocused)
            #expect(NotificationSoundManager.shared.soundWhenFocused)
            #expect(!NotificationSoundManager.shared.bannerWhenFocused)
            #expect(!controller.keyboardRecordingActive)
            #expect(controller.keybindEntries.count == KeybindRegistry.defaults.count)
        }
    }

    @Test func resetAllSettingsTakesTheBlockOutOfTheClaudeStatusLine() throws {
        try withIsolatedShellControlsContext { controller, _ in
            let home = FileManager.default.temporaryDirectory.appendingPathComponent("reset-" + UUID().uuidString)
            let claude = home.appendingPathComponent(".claude")
            try FileManager.default.createDirectory(at: claude, withIntermediateDirectories: true)
            ClaudePlanLimitsPreference.scriptHome = home
            defer {
                ClaudePlanLimitsPreference.scriptHome = nil
                try? FileManager.default.removeItem(at: home)
            }
            let settings = #"{"statusLine":{"type":"command","command":"bash ~/.claude/statusline.sh"}}"#
            try settings.write(to: claude.appendingPathComponent("settings.json"), atomically: true, encoding: .utf8)
            let script = claude.appendingPathComponent("statusline.sh")
            let original = "input=$(cat)\nprintf '%s' \"$input\"\n"
            try original.write(to: script, atomically: true, encoding: .utf8)
            try TokenClaudeLimits.install(home: home)
            #expect(TokenClaudeLimits.state(home: home) == .active)

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(try String(contentsOf: script, encoding: .utf8) == original)
        }
    }

    @Test func resetAllSettingsRestoresTheSettingsKeptOutsideTheConfigFile() throws {
        try withIsolatedShellControlsContext { controller, _ in
            let defaults = UserDefaults.standard
            let originalSessions = defaults.object(forKey: PersistentSessions.enabledDefaultsKey)
            let originalMicrophone = controller.dictationSelectedInputDeviceIdentifier
            let originalLoginItem = controller.loginItemService
            let loginItem = FakeLoginItemService(status: .enabled)
            defer {
                controller.loginItemService = originalLoginItem
                controller.dictationSelectedInputDeviceIdentifier = originalMicrophone
                if let originalSessions {
                    defaults.set(originalSessions, forKey: PersistentSessions.enabledDefaultsKey)
                } else {
                    defaults.removeObject(forKey: PersistentSessions.enabledDefaultsKey)
                }
            }

            // An explicit choice for each of the three, none of them the default.
            // Sessions stay off, so the test host never starts one.
            controller.persistentSessionsEnabled = false
            controller.dictationSelectedInputDeviceIdentifier = "unit-test-microphone-uid"
            controller.loginItemService = loginItem
            #expect(defaults.object(forKey: PersistentSessions.enabledDefaultsKey) != nil)
            #expect(DictationAudioDeviceStore.selectedUID() == "unit-test-microphone-uid")
            #expect(controller.launchAtLogin)
            // Neither value is stored in the model, so each row must be told.
            let sessionsRow = SettingsObservationProbe { _ = controller.persistentSessionsEnabled }
            let loginRow = SettingsObservationProbe { _ = controller.launchAtLogin }

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(sessionsRow.wasTold)
            #expect(loginRow.wasTold)

            // Keep Sessions Running returns to the default of this build.
            #expect(defaults.object(forKey: PersistentSessions.enabledDefaultsKey) == nil)
            // The microphone returns to System Default.
            #expect(controller.dictationSelectedInputDeviceIdentifier.isEmpty)
            #expect(DictationAudioDeviceStore.selectedUID() == nil)
            // Open YEN at Login is off.
            #expect(!controller.launchAtLogin)
            #expect(loginItem.unregisterCount == 1)
            #expect(loginItem.registerCount == 0)
        }
    }

    @Test func resetAllSettingsLeavesAnUnregisteredLoginItemAlone() throws {
        try withIsolatedShellControlsContext { controller, _ in
            let originalLoginItem = controller.loginItemService
            let loginItem = FakeLoginItemService(status: .notRegistered)
            defer { controller.loginItemService = originalLoginItem }
            controller.loginItemService = loginItem

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(loginItem.unregisterCount == 0)
            #expect(loginItem.registerCount == 0)
        }
    }

    @Test func restoreDefaultShortcutsRestoresShortcutsAndLeavesOtherSettingsAlone() throws {
        try withIsolatedShellControlsContext { controller, configURL in
            controller.loadKeybinds()
            let editable = try #require(controller.keybindEntries.first(where: { $0.isEditable }))
            let recorded = KeyTrigger(modifiers: KeyModifiers(cmd: true, ctrl: true, option: true), key: "u")
            #expect(controller.updateKeybind(stableId: editable.stableId, trigger: recorded) == .recorded)
            #expect(controller.keybindEntries.contains(where: { $0.isUserOverride }))

            controller.backgroundOpacity = 0.45
            controller.windowBorderEnabled = true
            controller.keyboardRecordingActive = true

            controller.restoreDefaultShortcutsForTesting()

            #expect(!controller.keyboardRecordingActive)
            #expect(controller.keybindEntries.count == KeybindRegistry.defaults.count)
            #expect(!controller.keybindEntries.contains(where: { $0.isUserOverride }))
            let restored = try #require(controller.keybindEntries.first(where: { $0.stableId == editable.stableId }))
            #expect(restored.currentTrigger == editable.defaultTrigger)
            // Only shortcuts are restored.
            #expect(controller.backgroundOpacity == 0.45)
            #expect(controller.windowBorderEnabled)

            let writtenConfig = try String(contentsOf: configURL, encoding: .utf8)
            #expect(!writtenConfig.contains(recorded.configString))
            #expect(writtenConfig.contains("background-opacity = 0.45"))
        }
    }

    @Test func liveTranscriptPreviewPersistsAndResets() throws {
        try withIsolatedShellControlsContext { controller, _ in
            controller.dictationLiveTranscriptPreviewEnabled = true

            #expect(controller.dictationLiveTranscriptPreviewEnabled)
            #expect(DictationPreviewPreferences.liveTranscriptEnabled)

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(!controller.dictationLiveTranscriptPreviewEnabled)
            #expect(!DictationPreviewPreferences.liveTranscriptEnabled)
        }
    }

    @Test func focusBehaviorPersistsAndResets() throws {
        try withIsolatedShellControlsContext { controller, _ in
            controller.soundWhenFocused = false
            controller.bannerWhenFocused = true

            #expect(!NotificationSoundManager.shared.soundWhenFocused)
            #expect(NotificationSoundManager.shared.bannerWhenFocused)

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(controller.soundWhenFocused)
            #expect(!controller.bannerWhenFocused)
            #expect(NotificationSoundManager.shared.soundWhenFocused)
            #expect(!NotificationSoundManager.shared.bannerWhenFocused)
        }
    }

    @Test func translateOnDictateSelectionTracksAvailableTargetsAndResets() throws {
        try withIsolatedShellControlsContext { controller, _ in
            controller.availableDictationTargetLanguages = [
                DictationTranslationLanguageCatalog.option(for: "es"),
                DictationTranslationLanguageCatalog.option(for: "fr")
            ]
            controller.translateOnDictateEnabled = true
            controller.dictationTranslateTargetLanguageIdentifier = "fr"

            #expect(controller.translateOnDictateEnabled)
            #expect(DictationTranslationPreferences.translateOnDictateEnabled)
            #expect(controller.dictationTranslateTargetLanguageIdentifier == "fr")
            #expect(DictationTranslationPreferences.targetLanguageIdentifier == "fr")

            controller.availableDictationTargetLanguages = [
                DictationTranslationLanguageCatalog.option(for: "es")
            ]
            #expect(controller.dictationTranslateTargetLanguageIdentifier == "es")
            #expect(DictationTranslationPreferences.targetLanguageIdentifier == "es")

            controller.availableDictationTargetLanguages = []
            #expect(!controller.translateOnDictateEnabled)
            #expect(!DictationTranslationPreferences.translateOnDictateEnabled)

            controller.availableDictationTargetLanguages = [
                DictationTranslationLanguageCatalog.option(for: "es"),
                DictationTranslationLanguageCatalog.option(for: "fr")
            ]
            controller.translateOnDictateEnabled = true
            #expect(controller.translateOnDictateEnabled)

            controller.resetAllSettingsToDefaultsForTesting()

            #expect(!controller.translateOnDictateEnabled)
            #expect(!DictationTranslationPreferences.translateOnDictateEnabled)
            #expect(
                controller.dictationTranslateTargetLanguageIdentifier
                    == SettingsController.normalizeDictationTranslationIdentifier(
                        DictationTranslationPreferences.preferredTargetLanguageIdentifier
                    )
            )
        }
    }

    @Test func capturedSettingsStateRestoresWhatAResetChanged() throws {
        try withIsolatedShellControlsContext { controller, configURL in
            try "font-size = 17\nbackground-opacity = 0.6\n".write(to: configURL, atomically: true, encoding: .utf8)
            controller.loadConfigForTesting()
            controller.windowBorderEnabled = true
            controller.soundWhenFocused = false
            controller.dictationLiveTranscriptPreviewEnabled = true
            let captured = controller.captureSettingsStateForTesting()

            controller.resetAllSettingsToDefaultsForTesting()
            #expect(controller.fontSize == 13)
            #expect(!controller.windowBorderEnabled)

            controller.restoreSettingsStateForTesting(captured)

            #expect(controller.fontSize == 17)
            #expect(controller.backgroundOpacity == 0.6)
            #expect(controller.windowBorderEnabled)
            #expect(!controller.soundWhenFocused)
            #expect(controller.dictationLiveTranscriptPreviewEnabled)
        }
    }

    @Test func capturedSettingsStateRestoresTheSessionAndMicrophoneChoices() throws {
        try withIsolatedShellControlsContext { controller, _ in
            let defaults = UserDefaults.standard
            let originalSessions = defaults.object(forKey: PersistentSessions.enabledDefaultsKey)
            let originalMicrophone = controller.dictationSelectedInputDeviceIdentifier
            defer {
                controller.dictationSelectedInputDeviceIdentifier = originalMicrophone
                if let originalSessions {
                    defaults.set(originalSessions, forKey: PersistentSessions.enabledDefaultsKey)
                } else {
                    defaults.removeObject(forKey: PersistentSessions.enabledDefaultsKey)
                }
            }

            controller.persistentSessionsEnabled = false
            controller.dictationSelectedInputDeviceIdentifier = "unit-test-microphone-uid"
            let captured = controller.captureSettingsStateForTesting()

            controller.resetAllSettingsToDefaultsForTesting()
            #expect(defaults.object(forKey: PersistentSessions.enabledDefaultsKey) == nil)
            #expect(controller.dictationSelectedInputDeviceIdentifier.isEmpty)

            // A reset whose save fails puts both choices back.
            controller.restoreSettingsStateForTesting(captured)

            #expect(defaults.object(forKey: PersistentSessions.enabledDefaultsKey) as? Bool == false)
            #expect(controller.dictationSelectedInputDeviceIdentifier == "unit-test-microphone-uid")
            #expect(DictationAudioDeviceStore.selectedUID() == "unit-test-microphone-uid")
        }
    }

    private func withIsolatedShellControlsContext(
        _ operation: (SettingsController, URL) throws -> Void
    ) throws {
        try TestExclusiveLock.withLock(named: "settings-shell-controls") {
            let controller = SettingsController.shared
            let baselineState = controller.captureSettingsStateForTesting()
            let originalBackgroundImagePath = controller.backgroundImagePath
            let originalSelectedSettingsTab = controller.selectedSettingsPane
            let tempRoot = FileManager.default.temporaryDirectory
                .appendingPathComponent("yen-settings-shell-\(UUID().uuidString)", isDirectory: true)
            let configURL = tempRoot.appendingPathComponent("config.yen", isDirectory: false)

            try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
            try "font-size = 14\n".write(to: configURL, atomically: true, encoding: .utf8)

            SettingsController._testSetConfigPathOverride(configURL.path)
            controller.hide()
            drainMainRunLoop()
            controller._testResetWindowState()
            controller.resetKeybindReloadStateForTesting()
            controller._testResetStatusState()
            controller.applyConfigContentsForTesting("font-size = 14\n")

            defer {
                controller.hide()
                drainMainRunLoop()
                controller._testResetWindowState()
                controller.resetKeybindReloadStateForTesting()
                // Restores into the temporary config, never the real one.
                controller.restoreSettingsStateForTesting(baselineState)
                controller.backgroundImagePath = originalBackgroundImagePath
                controller.selectedSettingsPane = originalSelectedSettingsTab
                controller._testResetStatusState()
                SettingsController._testSetConfigPathOverride(nil)
                try? FileManager.default.removeItem(at: tempRoot)
            }

            try operation(controller, configURL)
        }
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
}

/// A login item that never touches the system. A test sets `status` to act as
/// System Settings.
@MainActor
final class FakeLoginItemService: LoginItemService {
    private var storedStatus: SMAppService.Status
    /// How often the status was asked for. The real one is a system call.
    private(set) var statusReadCount = 0
    private(set) var registerCount = 0
    private(set) var unregisterCount = 0

    init(status: SMAppService.Status) {
        storedStatus = status
    }

    var status: SMAppService.Status {
        get {
            statusReadCount += 1
            return storedStatus
        }
        set { storedStatus = newValue }
    }

    func resetStatusReadCount() {
        statusReadCount = 0
    }

    /// When set, `register` throws it and the status stays as it was.
    var registerError: Error?

    func register() throws {
        registerCount += 1
        if let registerError { throw registerError }
        storedStatus = .enabled
    }

    func unregister() throws {
        unregisterCount += 1
        storedStatus = .notRegistered
    }
}
