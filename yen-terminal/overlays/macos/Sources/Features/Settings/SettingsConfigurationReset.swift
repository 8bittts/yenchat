import Foundation

/// Everything a reset changes, captured before the reset so a failed save can
/// put it back.
struct SettingsConfigurationRollbackState {
    struct DictationState {
        let liveTranscriptPreviewEnabled: Bool
        let translateOnDictateEnabled: Bool
        let targetLanguageIdentifier: String
        /// The microphone picker identifier; empty for System Default.
        let inputDeviceIdentifier: String
    }

    let configExisted: Bool
    let configContents: String?
    let workspaceState: WorkspacePreferenceState
    let windowBorderState: WindowBorderPreferenceState
    /// The stored Keep Sessions Running choice; nil when the build default applies.
    let persistentSessionsPreference: Bool?
    let dictation: DictationState
    let soundWhenFocused: Bool
    let bannerWhenFocused: Bool
    let notificationSoundSelectionID: String
}

/// The reset transaction: capture, change, save, and restore when the save fails.
@MainActor
enum SettingsConfigurationReset {
    static func reset(
        captureRollback: () -> SettingsConfigurationRollbackState,
        mutate: () -> Void,
        persist: () -> Bool,
        restore: (SettingsConfigurationRollbackState) -> Void
    ) -> Bool {
        let rollback = captureRollback()
        mutate()
        guard persist() else {
            restore(rollback)
            return false
        }
        return true
    }

    static func captureRollbackState(
        configPath: String,
        workspace: WorkspacePreferenceState,
        dictation: SettingsConfigurationRollbackState.DictationState
    ) -> SettingsConfigurationRollbackState {
        let fileExists = FileManager.default.fileExists(atPath: configPath)
        let contents = fileExists
            ? (try? String(contentsOfFile: configPath, encoding: .utf8))
            : nil

        let manager = NotificationSoundManager.shared

        return SettingsConfigurationRollbackState(
            configExisted: fileExists,
            configContents: contents,
            workspaceState: workspace,
            windowBorderState: WindowBorderPreferences.state(),
            persistentSessionsPreference: persistentSessionsPreference(),
            dictation: dictation,
            soundWhenFocused: manager.soundWhenFocused,
            bannerWhenFocused: manager.bannerWhenFocused,
            notificationSoundSelectionID: manager.soundName()
        )
    }

    static func restoreRollbackState(
        _ rollback: SettingsConfigurationRollbackState,
        configPath: String,
        writeConfigFile: (String) throws -> Void,
        restoreWorkspacePreferenceState: (WorkspacePreferenceState) -> Void,
        restoreDictation: (SettingsConfigurationRollbackState.DictationState) -> Void
    ) {
        if rollback.configExisted {
            if let contents = rollback.configContents {
                try? writeConfigFile(contents)
            }
        } else {
            try? FileManager.default.removeItem(atPath: configPath)
        }

        restoreWorkspacePreferenceState(rollback.workspaceState)
        WindowBorderPreferences.store(rollback.windowBorderState)
        storePersistentSessionsPreference(rollback.persistentSessionsPreference)

        restoreDictation(rollback.dictation)

        let manager = NotificationSoundManager.shared
        manager.soundWhenFocused = rollback.soundWhenFocused
        manager.bannerWhenFocused = rollback.bannerWhenFocused
        manager.setSoundName(rollback.notificationSoundSelectionID)
    }

    /// The stored Keep Sessions Running choice, or nil when none is stored and
    /// the build default applies (`PersistentSessions.isEnabled`).
    static func persistentSessionsPreference(defaults: UserDefaults = .standard) -> Bool? {
        defaults.object(forKey: PersistentSessions.enabledDefaultsKey) as? Bool
    }

    /// Stores a Keep Sessions Running choice; nil removes it, which is the reset.
    static func storePersistentSessionsPreference(_ value: Bool?, defaults: UserDefaults = .standard) {
        if let value {
            defaults.set(value, forKey: PersistentSessions.enabledDefaultsKey)
        } else {
            defaults.removeObject(forKey: PersistentSessions.enabledDefaultsKey)
        }
    }

    static func resetNotificationPreferencesToDefaults() {
        let manager = NotificationSoundManager.shared
        manager.setSoundName(NotificationSoundManager.silentSelectionID)
        manager.soundWhenFocused = true
        manager.bannerWhenFocused = false
    }
}
