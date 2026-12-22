import AppKit
import AVFoundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsNotificationSoundControlsTests {
    @Test func choosingAnAlertSoundStoresItAndUpdatesItsRow() {
        let controller = SettingsController.shared
        let original = controller.notificationSoundSelection
        defer { controller.notificationSoundSelection = original }
        controller.notificationSoundSelection = NotificationSoundManager.silentSelectionID

        let row = SettingsObservationProbe { _ = controller.notificationSoundSelection }
        controller.notificationSoundSelection = NotificationSoundManager.jpTheCatSelectionID

        #expect(row.wasTold)
        #expect(controller.notificationSoundSelection == NotificationSoundManager.jpTheCatSelectionID)
        #expect(NotificationSoundManager.shared.soundName() == NotificationSoundManager.jpTheCatSelectionID)
    }

    @Test func selectingNoneCancelsPendingPreviewAndStopsCurrentPreviewImmediately() throws {
        let controller = SettingsController.shared
        let manager = NotificationSoundManager.shared
        let sound = try #require(NSDataAsset(name: NotificationSoundManager.jpTheCatAssetName))
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectPreviewSound(try AVAudioPlayer(data: sound.data))
        controller.previewSound("system:pending-preview")
        #expect(controller._testHasPendingNotificationPreview)
        #expect(manager.isPreviewPlaying)

        controller.previewSound(NotificationSoundManager.silentSelectionID)
        #expect(!controller._testHasPendingNotificationPreview)
        #expect(!manager.isPreviewPlaying)
        #expect(manager._testPreviewSound() == nil)
    }
}
