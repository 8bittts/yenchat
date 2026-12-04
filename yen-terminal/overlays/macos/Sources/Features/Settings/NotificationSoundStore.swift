import Foundation

struct NotificationServiceSettings: Equatable {
    var selectionID: String
    var deliveryMode: NotificationDeliveryMode
    var volume: Double

    @MainActor
    static func capture(for service: NotificationService) -> Self {
        let manager = NotificationSoundManager.shared
        return Self(
            selectionID: manager.soundName(for: service),
            deliveryMode: manager.deliveryMode(for: service),
            volume: manager.volume(for: service)
        )
    }

    @MainActor
    static func captureAll() -> [NotificationService: Self] {
        Dictionary(uniqueKeysWithValues: NotificationService.configurableCases.map { ($0, capture(for: $0)) })
    }
}

/// One alert sound row of the Notifications pane.
struct NotificationServicePreference: Identifiable, Equatable {
    let service: NotificationService
    let selection: String
    let deliveryMode: NotificationDeliveryMode
    let volume: Double

    var id: NotificationService { service }
}

/// Persists edits from the controller's service accessors and focus toggles.
/// Hydration suppresses persistence while the controller loads manager snapshots.
@MainActor
final class NotificationSoundStore {
    /// Prevents hydration from writing preferences back to the manager.
    var suppressSoundManagerSync = false

    func syncSoundNamePreference(
        _ selectionID: String,
        oldValue: String,
        for service: NotificationService
    ) {
        guard !suppressSoundManagerSync, selectionID != oldValue else { return }
        NotificationSoundManager.shared.setSoundName(selectionID, for: service)
    }

    func syncSoundDeliveryModePreference(
        _ mode: NotificationDeliveryMode,
        oldValue: NotificationDeliveryMode,
        for service: NotificationService
    ) {
        guard !suppressSoundManagerSync, mode != oldValue else { return }
        NotificationSoundManager.shared.setDeliveryMode(mode, for: service)
    }

    func syncSoundVolumePreference(
        _ volume: Double,
        oldValue: Double,
        for service: NotificationService
    ) {
        guard !suppressSoundManagerSync, volume != oldValue else { return }
        NotificationSoundManager.shared.setVolume(volume, for: service)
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
