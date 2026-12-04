import Foundation
import Testing
import UserNotifications
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsSoundsStateTests {
    @Test func aPermissionPollTellsThePaneOnlyWhenAGrantChanges() {
        let controller = SettingsController.shared
        let originalAccessibilityGranted = controller.accessibilityGranted
        let originalMicrophoneGranted = controller.microphoneGranted
        let originalSpeechRecognitionGranted = controller.speechRecognitionGranted
        let originalNotificationAuthorizationStatus = controller.notificationAuthorizationStatus
        let originalLocalServiceIssueDetail = controller.dictationLocalServiceIssueDetail
        defer {
            controller.accessibilityGranted = originalAccessibilityGranted
            controller.microphoneGranted = originalMicrophoneGranted
            controller.speechRecognitionGranted = originalSpeechRecognitionGranted
            controller.notificationAuthorizationStatus = originalNotificationAuthorizationStatus
            controller.dictationLocalServiceIssueDetail = originalLocalServiceIssueDetail
        }
        controller.accessibilityGranted = false
        controller.microphoneGranted = false
        controller.speechRecognitionGranted = false
        controller.notificationAuthorizationStatus = .notDetermined
        controller.dictationLocalServiceIssueDetail = ""

        func watchPermissionRows() -> SettingsObservationProbe {
            SettingsObservationProbe {
                _ = controller.accessibilityGranted
                _ = controller.microphoneGranted
                _ = controller.speechRecognitionGranted
                _ = controller.notificationAuthorizationAllowsDelivery
                _ = controller.notificationAuthorizationStatusLabel
                _ = controller.dictationLocalSpeechServiceReady
            }
        }

        // The poll writes every value on each tick. Unchanged values are silent.
        let unchanged = watchPermissionRows()
        controller.accessibilityGranted = false
        controller.microphoneGranted = false
        controller.speechRecognitionGranted = false
        controller.notificationAuthorizationStatus = .notDetermined
        controller.dictationLocalServiceIssueDetail = ""
        #expect(!unchanged.wasTold)

        let microphone = watchPermissionRows()
        controller.microphoneGranted = true
        #expect(microphone.wasTold)

        let notifications = watchPermissionRows()
        #expect(!controller.notificationAuthorizationAllowsDelivery)
        controller.notificationAuthorizationStatus = .authorized
        #expect(notifications.wasTold)
        #expect(controller.notificationAuthorizationAllowsDelivery)

        let speechService = watchPermissionRows()
        #expect(controller.dictationLocalSpeechServiceReady)
        controller.dictationLocalServiceIssueDetail = "Local speech unavailable."
        #expect(speechService.wasTold)
        #expect(!controller.dictationLocalSpeechServiceReady)
    }

    @Test func alertSoundRowsFollowEachServiceEdit() {
        let controller = SettingsController.shared
        let originalGeneralSound = controller.notificationSoundSelection(for: .general)
        let originalBuildDeliveryMode = controller.notificationSoundDeliveryMode(for: .build)
        let originalBuildVolume = controller.notificationSoundVolume(for: .build)
        defer {
            controller.setNotificationSoundSelection(originalGeneralSound, for: .general)
            controller.setNotificationSoundDeliveryMode(originalBuildDeliveryMode, for: .build)
            controller.setNotificationSoundVolume(originalBuildVolume, for: .build)
        }
        controller.setNotificationSoundSelection("none", for: .general)
        controller.setNotificationSoundDeliveryMode(.bannerOnly, for: .build)
        controller.setNotificationSoundVolume(0.4, for: .build)

        func row(_ service: NotificationService) -> NotificationServicePreference? {
            controller.notificationServicePreferences.first { $0.service == service }
        }
        #expect(
            controller.notificationServicePreferences.map(\.service) == NotificationService.configurableCases
        )

        let selection = SettingsObservationProbe { _ = controller.notificationServicePreferences }
        controller.setNotificationSoundSelection("system:hero", for: .general)
        #expect(selection.wasTold)
        #expect(row(.general)?.selection == "system:hero")

        let delivery = SettingsObservationProbe { _ = controller.notificationServicePreferences }
        controller.setNotificationSoundDeliveryMode(.soundOnly, for: .build)
        #expect(delivery.wasTold)
        #expect(row(.build)?.deliveryMode == .soundOnly)

        let volume = SettingsObservationProbe { _ = controller.notificationServicePreferences }
        controller.setNotificationSoundVolume(0.75, for: .build)
        #expect(volume.wasTold)
        #expect(row(.build)?.volume == 0.75)
    }
}
