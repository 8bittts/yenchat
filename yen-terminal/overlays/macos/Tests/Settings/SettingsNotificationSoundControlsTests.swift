import AVFoundation
import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsNotificationSoundControlsTests {
    @Test func soundEditsPersistOnlyChangedValues() throws {
        let controller = SettingsController.shared
        let manager = NotificationSoundManager.shared
        let sound = try #require(manager.systemSounds.first)
        let controllerBefore = controller.notificationSoundSelection
        let managerBefore = manager.soundName()
        defer {
            controller.notificationSoundSelection = controllerBefore
            manager.setSoundName(managerBefore)
            manager._testResetPreferenceMutationCounts()
        }

        controller.notificationSoundSelection = NotificationSoundManager.silentSelectionID
        manager._testResetPreferenceMutationCounts()

        controller.notificationSoundSelection = sound.id
        #expect(controller.notificationSoundSelection == sound.id)
        #expect(manager.soundName() == sound.id)
        #expect(manager._testPreferenceMutationCounts == NotificationSoundPreferenceMutationCounts(
            soundSelectionWrites: 1
        ))

        manager._testResetPreferenceMutationCounts()
        controller.notificationSoundSelection = sound.id
        #expect(manager._testPreferenceMutationCounts == .zero)
    }

    @Test func selectingNoneCancelsPendingPreviewAndStopsCurrentPreviewImmediately() throws {
        let controller = SettingsController.shared
        let manager = NotificationSoundManager.shared
        let player = try AVAudioPlayer(contentsOf: firstSystemSoundURL(fileManager: .default))
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectPreviewSound(player)
        controller.previewSound("system:pending-preview")

        #expect(controller._testHasPendingNotificationPreview)
        #expect(manager.isPreviewPlaying)

        controller.previewSound("none")

        #expect(!controller._testHasPendingNotificationPreview)
        #expect(manager._testPreviewSound() == nil)
        #expect(!manager.isPreviewPlaying)
    }

    private func firstSystemSoundURL(fileManager: FileManager) throws -> URL {
        let root = URL(fileURLWithPath: "/System/Library/Sounds", isDirectory: true)
        let urls = try fileManager.contentsOfDirectory(
            at: root,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )

        guard let soundURL = urls.first(where: { ["aiff", "wav", "caf", "m4a"].contains($0.pathExtension.lowercased()) }) else {
            throw SettingsNotificationSoundControlsTestError.noSystemSoundFound
        }

        return soundURL
    }
}

private enum SettingsNotificationSoundControlsTestError: Error {
    case noSystemSoundFound
}
