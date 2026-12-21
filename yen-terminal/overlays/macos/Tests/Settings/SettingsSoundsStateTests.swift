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

    @Test func theAlertSoundRowFollowsAnEdit() {
        let controller = SettingsController.shared
        let originalSound = controller.notificationSoundSelection
        defer { controller.notificationSoundSelection = originalSound }
        controller.notificationSoundSelection = "none"

        let selection = SettingsObservationProbe { _ = controller.notificationSoundSelection }
        controller.notificationSoundSelection = "system:hero"
        #expect(selection.wasTold)
        #expect(controller.notificationSoundSelection == "system:hero")
    }
}
