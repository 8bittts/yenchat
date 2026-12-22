import AVFoundation
import Foundation
import Speech
import Testing
import UserNotifications
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsSoundsStateTests {
    @Test func aPermissionPollTellsThePaneOnlyWhenAGrantChanges() {
        let controller = SettingsController.shared
        let originalPermissionRows = controller.dictationPermissionRows
        let originalNotificationAuthorizationStatus = controller.notificationAuthorizationStatus
        let originalLocalServiceIssueDetail = controller.dictationLocalServiceIssueDetail
        defer {
            controller.dictationPermissionRows = originalPermissionRows
            controller.notificationAuthorizationStatus = originalNotificationAuthorizationStatus
            controller.dictationLocalServiceIssueDetail = originalLocalServiceIssueDetail
        }
        let nothingAllowed = DictationPermissionMenuPolicy.permissionRows(
            accessibilityTrusted: false,
            microphoneStatus: .notDetermined,
            speechStatus: .notDetermined
        )
        controller.dictationPermissionRows = nothingAllowed
        controller.notificationAuthorizationStatus = .notDetermined
        controller.dictationLocalServiceIssueDetail = ""

        func watchPermissionRows() -> SettingsObservationProbe {
            SettingsObservationProbe {
                _ = controller.dictationPermissionRows
                _ = controller.notificationAuthorizationAllowsDelivery
                _ = controller.notificationAuthorizationStatusLabel
                _ = controller.dictationLocalSpeechServiceReady
            }
        }

        // The poll writes every value on each tick. Unchanged values are silent.
        let unchanged = watchPermissionRows()
        controller.dictationPermissionRows = nothingAllowed
        controller.notificationAuthorizationStatus = .notDetermined
        controller.dictationLocalServiceIssueDetail = ""
        #expect(!unchanged.wasTold)

        let microphone = watchPermissionRows()
        controller.dictationPermissionRows = DictationPermissionMenuPolicy.permissionRows(
            accessibilityTrusted: false,
            microphoneStatus: .authorized,
            speechStatus: .notDetermined
        )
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
        controller.notificationSoundSelection = NotificationSoundManager.jpTheCatSelectionID
        #expect(selection.wasTold)
        #expect(controller.notificationSoundSelection == NotificationSoundManager.jpTheCatSelectionID)
    }
}
