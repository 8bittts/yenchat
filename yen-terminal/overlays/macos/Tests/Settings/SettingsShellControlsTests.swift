import Foundation
import ServiceManagement
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsShellControlsTests {
    private let defaults = UserDefaults.standard

    /// Changes one or more settings in each group a reset covers.
    private func changeEveryGroup(_ controller: SettingsController) {
        controller.backgroundOpacity = 0.45
        controller.windowBorderEnabled = true
        controller.windowBorderWidth = 6.5
        controller.paneStyle = .compact
        controller.splitPaneLabelsEnabled = false
        controller.dictationLiveTranscriptPreviewEnabled = true
        controller.dictationSelectedInputDeviceIdentifier = "unit-test-microphone-uid"
        controller.soundWhenFocused = false
        controller.bannerWhenFocused = true
        controller.notificationSoundSelection = NotificationSoundManager.jpTheCatSelectionID
        controller.persistentSessionsEnabled = false
        defaults.set(true, forKey: TokenClaudeUsage.enabledKey)
        defaults.set(false, forKey: TokenLimitAlerts.enabledKey)
    }

    private func withLoginItemOn(_ operation: (FakeLoginItemService) throws -> Void) rethrows {
        let controller = SettingsController.shared
        let original = controller.loginItemService
        defer { controller.loginItemService = original }
        let loginItem = FakeLoginItemService(status: .enabled)
        controller.loginItemService = loginItem
        try operation(loginItem)
    }

    @Test func resetAllSettingsRestoresEveryGroupOfSettings() throws {
        let settings = try SettingsSandbox(config: "font-size = 14\n")
        defer { settings.end() }
        let controller = settings.controller
        try withLoginItemOn { loginItem in
            changeEveryGroup(controller)
            controller.keyboardRecordingActive = true
            #expect(controller.launchAtLogin)

            // The model keeps no copy of these, so each row must be told.
            let rows = [
                SettingsObservationProbe { _ = controller.soundWhenFocused },
                SettingsObservationProbe { _ = controller.bannerWhenFocused },
                SettingsObservationProbe { _ = controller.persistentSessionsEnabled },
                SettingsObservationProbe { _ = controller.launchAtLogin },
            ]
            controller.resetAllSettingsToDefaultsForTesting()
            #expect(rows.map(\.wasTold) == [true, true, true, true])

            #expect(controller.statusSeverity == .success)
            #expect(controller.fontSize == 13)
            #expect(controller.backgroundOpacity == 1.0)
            try #expect(!settings.config.contains("background-opacity = 0.45"))
            #expect(controller.windowBorderState == WindowBorderPreferences.defaultState)
            #expect(WindowBorderPreferences.state() == WindowBorderPreferences.defaultState)
            #expect(controller.captureWorkspacePreferenceState() == WorkspacePreferences.defaultState)
            #expect(WorkspacePreferences.state() == WorkspacePreferences.defaultState)
            #expect(!controller.dictationLiveTranscriptPreviewEnabled)
            #expect(!DictationPreviewPreferences.liveTranscriptEnabled)
            // The microphone returns to System Default.
            #expect(controller.dictationSelectedInputDeviceIdentifier.isEmpty)
            #expect(DictationAudioDeviceStore.selectedUID() == nil)
            #expect(NotificationSoundManager.shared.soundWhenFocused)
            #expect(!NotificationSoundManager.shared.bannerWhenFocused)
            #expect(NotificationSoundManager.shared.soundName() == NotificationSoundManager.silentSelectionID)
            // Keep Sessions Running returns to the default of this build.
            #expect(SettingsConfigurationReset.persistentSessionsPreference() == nil)
            #expect(defaults.object(forKey: TokenClaudeUsage.enabledKey) == nil)
            #expect(defaults.object(forKey: TokenLimitAlerts.enabledKey) == nil)
            #expect(!controller.keyboardRecordingActive)
            #expect(controller.keybindEntries.count == KeybindRegistry.defaults.count)
            #expect(!controller.launchAtLogin)
            #expect(loginItem.unregisterCount == 1)

            // A login item that is off is left alone.
            controller.resetAllSettingsToDefaultsForTesting()
            #expect(loginItem.unregisterCount == 1)
            #expect(loginItem.registerCount == 0)
        }
    }

    @Test func aResetThatCannotBeSavedPutsEverySettingBack() throws {
        let settings = try SettingsSandbox(config: "font-size = 17\n")
        defer { settings.end() }
        let controller = settings.controller
        try withLoginItemOn { loginItem in
            changeEveryGroup(controller)
            controller.flushPendingRealTimeConfigSyncForApplicationTermination()
            let saved = try settings.config
            #expect(saved.contains("background-opacity = 0.45"))
            let border = controller.windowBorderState
            let workspace = controller.captureWorkspacePreferenceState()

            try settings.lockFolder()
            controller.resetAllSettingsToDefaultsForTesting()

            #expect(controller.statusMessage.hasPrefix("Reset failed: "))
            #expect(controller.statusMessage.contains("config.yen"), "the notice says what failed")
            #expect(controller.statusSeverity == .error)
            try #expect(settings.config == saved)
            #expect(controller.fontSize == 17)
            #expect(controller.backgroundOpacity == 0.45)
            #expect(controller.windowBorderState == border)
            #expect(WindowBorderPreferences.state() == border)
            #expect(controller.captureWorkspacePreferenceState() == workspace)
            #expect(WorkspacePreferences.state() == workspace)
            #expect(controller.dictationLiveTranscriptPreviewEnabled)
            #expect(controller.dictationSelectedInputDeviceIdentifier == "unit-test-microphone-uid")
            #expect(DictationAudioDeviceStore.selectedUID() == "unit-test-microphone-uid")
            #expect(!controller.soundWhenFocused)
            #expect(controller.bannerWhenFocused)
            #expect(controller.notificationSoundSelection == NotificationSoundManager.jpTheCatSelectionID)
            #expect(SettingsConfigurationReset.persistentSessionsPreference() == false)
            #expect(defaults.bool(forKey: TokenClaudeUsage.enabledKey))
            #expect(loginItem.unregisterCount == 0)
        }
    }

    @Test func restoreDefaultShortcutsRestoresShortcutsAndLeavesOtherSettingsAlone() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.loadKeybinds()
        let editable = try #require(controller.keybindEntries.first { $0.isEditable })
        let recorded = KeyTrigger(modifiers: KeyModifiers(cmd: true, ctrl: true, option: true), key: "u")
        #expect(controller.updateKeybind(stableId: editable.stableId, trigger: recorded) == .recorded)
        controller.flushPendingRealTimeConfigSyncForApplicationTermination()
        try #expect(settings.config.contains(recorded.configString))

        controller.backgroundOpacity = 0.45
        controller.windowBorderEnabled = true
        controller.keyboardRecordingActive = true

        controller.restoreDefaultShortcutsForTesting()

        #expect(!controller.keyboardRecordingActive)
        #expect(controller.keybindEntries.count == KeybindRegistry.defaults.count)
        #expect(!controller.keybindEntries.contains { $0.isUserOverride })
        let restored = controller.keybindEntries.first { $0.stableId == editable.stableId }
        #expect(restored?.currentTrigger == editable.defaultTrigger)
        try #expect(!settings.config.contains(recorded.configString))
        // Only shortcuts are restored.
        #expect(controller.windowBorderEnabled)
        try #expect(settings.config.contains("background-opacity = 0.45"))
    }

    @Test func translateOnDictateSelectionTracksAvailableTargetsAndResets() throws {
        let settings = try SettingsSandbox()
        let controller = settings.controller
        let hostLanguages = controller.availableDictationTargetLanguages
        defer {
            controller.availableDictationTargetLanguages = hostLanguages
            settings.end()
        }
        func offer(_ languages: String...) {
            controller.availableDictationTargetLanguages = languages.map(DictationTranslationLanguageCatalog.option)
        }

        offer("es", "fr")
        controller.translateOnDictateEnabled = true
        controller.dictationTranslateTargetLanguageIdentifier = "fr"
        #expect(DictationTranslationPreferences.translateOnDictateEnabled)
        #expect(DictationTranslationPreferences.targetLanguageIdentifier == "fr")

        offer("es")
        #expect(controller.dictationTranslateTargetLanguageIdentifier == "es")
        #expect(DictationTranslationPreferences.targetLanguageIdentifier == "es")

        offer()
        #expect(!controller.translateOnDictateEnabled)
        #expect(!DictationTranslationPreferences.translateOnDictateEnabled)

        offer("es", "fr")
        controller.translateOnDictateEnabled = true
        controller.resetAllSettingsToDefaultsForTesting()

        #expect(!controller.translateOnDictateEnabled)
        #expect(!DictationTranslationPreferences.translateOnDictateEnabled)
        #expect(
            controller.dictationTranslateTargetLanguageIdentifier
                == DictationTranslationPreferences.normalizeLanguageIdentifier(
                    DictationTranslationPreferences.preferredTargetLanguageIdentifier
                )
        )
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
    var statusAfterRegister = SMAppService.Status.enabled
    var statusAfterUnregister = SMAppService.Status.notRegistered

    func register() throws {
        registerCount += 1
        if let registerError { throw registerError }
        storedStatus = statusAfterRegister
    }

    func unregister() throws {
        unregisterCount += 1
        storedStatus = statusAfterUnregister
    }
}
