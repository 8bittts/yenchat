import Foundation

/// Persists edits from the controller's alert sound and focus toggles.
/// Hydration suppresses persistence while the controller loads the manager's values.
@MainActor
final class NotificationSoundStore {
    /// Prevents hydration from writing preferences back to the manager.
    var suppressSoundManagerSync = false

    func syncSoundNamePreference(_ selectionID: String, oldValue: String) {
        guard !suppressSoundManagerSync, selectionID != oldValue else { return }
        NotificationSoundManager.shared.setSoundName(selectionID)
    }

    func syncSoundFocusBehaviorPreference(
        _ enabled: Bool,
        oldValue: Bool,
        keyPath: ReferenceWritableKeyPath<NotificationSoundManager, Bool>
    ) {
        guard !suppressSoundManagerSync, enabled != oldValue else { return }
        NotificationSoundManager.shared[keyPath: keyPath] = enabled
    }
}
