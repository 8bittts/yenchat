import AVFoundation
import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct NotificationSoundImportTests {
    @Test func aStoredValueThatIsNoSoundIsSilenceAndStaysStored() {
        let manager = NotificationSoundManager.shared
        let defaults = UserDefaults.standard
        let key = NotificationSoundManager.soundKey
        let original = defaults.object(forKey: key)
        defer { restore(defaults, key: key, value: original) }

        for stored in ["custom:Build%20Done", "bundled:Pack:Tone", "unknown-selection-shape", "", "system:"] {
            defaults.set(stored, forKey: key)
            #expect(manager.soundName() == NotificationSoundManager.silentSelectionID, "\(stored)")
            #expect(!manager.resolveAndPlay(), "\(stored)")
            // Reading never rewrites what is stored.
            #expect(defaults.string(forKey: key) == stored, "\(stored)")
        }
    }

    @Test func aStoredSoundIsReadTrimmed() throws {
        let manager = NotificationSoundManager.shared
        let defaults = UserDefaults.standard
        let key = NotificationSoundManager.soundKey
        let original = defaults.object(forKey: key)
        defer { restore(defaults, key: key, value: original) }
        let selectionID = try firstSystemSoundSelectionID(manager: manager, fileManager: .default)

        defaults.set("  \(selectionID)\n", forKey: key)
        #expect(manager.soundName() == selectionID)
    }

    @Test func choosingASoundStoresItsPlayableForm() throws {
        let manager = NotificationSoundManager.shared
        let defaults = UserDefaults.standard
        let key = NotificationSoundManager.soundKey
        let original = defaults.object(forKey: key)
        defer { restore(defaults, key: key, value: original) }
        let selectionID = try firstSystemSoundSelectionID(manager: manager, fileManager: .default)

        manager.setSoundName(selectionID)
        #expect(defaults.string(forKey: key) == selectionID)
        manager.setSoundName("system:no-such-sound-\(UUID().uuidString)")
        #expect(defaults.string(forKey: key) == NotificationSoundManager.silentSelectionID)
    }

    @Test func aPreviewOfNoSoundDoesNotPlay() {
        let manager = NotificationSoundManager.shared
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager.playPreview(soundName: "custom:retired-tone")
        #expect(!manager.isPreviewPlaying)

        manager.playPreview(soundName: "system:no-such-sound-\(UUID().uuidString)")
        #expect(!manager.isPreviewPlaying)
    }

    @Test func playbackLifecycleFinishCleansOnlyMatchedReferences() async throws {
        let manager = NotificationSoundManager.shared
        let source = try firstSystemSoundURL(fileManager: .default)
        let previewPlayer = try AVAudioPlayer(contentsOf: source)
        let alertPlayer = try AVAudioPlayer(contentsOf: source)
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectActiveSound(alertPlayer)
        manager._testInjectPreviewSound(previewPlayer)

        manager.audioPlayerDidFinishPlaying(previewPlayer, successfully: true)
        await settlePlaybackDelegateCallbacks()

        #expect(manager._testActiveSound() === alertPlayer)
        #expect(manager._testPreviewSound() == nil)
        #expect(!manager.isPreviewPlaying)

        manager.audioPlayerDidFinishPlaying(alertPlayer, successfully: true)
        await settlePlaybackDelegateCallbacks()
        #expect(manager._testActiveSound() == nil)
    }

    @Test func playbackLifecycleDecodeErrorCleansOnlyMatchedReferences() async throws {
        let manager = NotificationSoundManager.shared
        let source = try firstSystemSoundURL(fileManager: .default)
        let failingPlayer = try AVAudioPlayer(contentsOf: source)
        let untouchedPlayer = try AVAudioPlayer(contentsOf: source)
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectActiveSound(untouchedPlayer)
        manager._testInjectPreviewSound(failingPlayer)

        manager.audioPlayerDecodeErrorDidOccur(failingPlayer, error: NotificationSoundImportTestError.syntheticDecodeFailure)
        await settlePlaybackDelegateCallbacks()

        #expect(manager._testActiveSound() === untouchedPlayer)
        #expect(manager._testPreviewSound() == nil)
        #expect(!manager.isPreviewPlaying)
    }

    @Test func playbackLifecycleFinishKeepsNewerReplay() async throws {
        let manager = NotificationSoundManager.shared
        let source = try firstSystemSoundURL(fileManager: .default)
        let oldPlayer = try AVAudioPlayer(contentsOf: source)
        let replayPlayer = try AVAudioPlayer(contentsOf: source)
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectActiveSound(oldPlayer)
        manager._testInjectActiveSound(replayPlayer)
        manager._testInjectPreviewSound(replayPlayer)

        manager.audioPlayerDidFinishPlaying(oldPlayer, successfully: true)
        await settlePlaybackDelegateCallbacks()

        #expect(manager._testActiveSound() === replayPlayer)
        #expect(manager._testPreviewSound() === replayPlayer)
        #expect(manager.isPreviewPlaying)
    }

    @Test func playbackLifecycleDecodeErrorIgnoresUntrackedPlayer() async throws {
        let manager = NotificationSoundManager.shared
        let source = try firstSystemSoundURL(fileManager: .default)
        let trackedPlayer = try AVAudioPlayer(contentsOf: source)
        let untrackedPlayer = try AVAudioPlayer(contentsOf: source)
        manager._testResetPlaybackState()
        defer { manager._testResetPlaybackState() }

        manager._testInjectActiveSound(trackedPlayer)
        manager._testInjectPreviewSound(trackedPlayer)

        manager.audioPlayerDecodeErrorDidOccur(untrackedPlayer, error: nil)
        await settlePlaybackDelegateCallbacks()

        #expect(manager._testActiveSound() === trackedPlayer)
        #expect(manager._testPreviewSound() === trackedPlayer)
        #expect(manager.isPreviewPlaying)
    }

    @Test func repeatedSystemPlaybackCachesURLResolutionWithoutReusingPlayers() throws {
        let manager = NotificationSoundManager.shared
        let selectionID = try firstSystemSoundSelectionID(manager: manager, fileManager: .default)
        let defaults = UserDefaults.standard
        let original = defaults.object(forKey: NotificationSoundManager.soundKey)

        manager._testResetPlaybackState()
        manager._testResetSoundFileURLResolutionCache()
        defer {
            stopAllPlayback(manager)
            restore(defaults, key: NotificationSoundManager.soundKey, value: original)
            manager._testResetSoundFileURLResolutionCache()
        }

        defaults.set(selectionID, forKey: NotificationSoundManager.soundKey)

        #expect(manager.resolveAndPlay())
        let firstPlayer = manager._testActiveSound()
        #expect(manager._testSoundFileURLResolutionSearchCount == 1)

        // A second alert replaces the first sound and reads no file name again.
        #expect(manager.resolveAndPlay())
        let secondPlayer = manager._testActiveSound()
        #expect(manager._testSoundFileURLResolutionSearchCount == 1)

        #expect(firstPlayer != nil)
        #expect(secondPlayer != nil)
        if let firstPlayer, let secondPlayer {
            #expect(firstPlayer !== secondPlayer)
            #expect(!firstPlayer.isPlaying)
        }
    }

    @Test func refreshSystemSoundsInvalidatesURLResolutionCache() throws {
        let manager = NotificationSoundManager.shared
        let selectionID = try firstSystemSoundSelectionID(manager: manager, fileManager: .default)

        stopAllPlayback(manager)
        manager._testResetSoundFileURLResolutionCache()
        defer {
            stopAllPlayback(manager)
            manager._testResetSoundFileURLResolutionCache()
        }

        manager.playPreview(soundName: selectionID)
        #expect(manager._testSoundFileURLResolutionSearchCount == 1)
        manager.stopPreview()

        manager.refreshSystemSounds()
        manager.playPreview(soundName: selectionID)
        #expect(manager._testSoundFileURLResolutionSearchCount == 2)
    }

    private func settlePlaybackDelegateCallbacks() async {
        await Task.yield()
        try? await Task.sleep(nanoseconds: 50_000_000)
        await Task.yield()
    }

    private func firstSystemSoundURL(fileManager: FileManager) throws -> URL {
        let systemDir = URL(fileURLWithPath: "/System/Library/Sounds", isDirectory: true)
        let files = try fileManager.contentsOfDirectory(atPath: systemDir.path)
        for ext in Self.audioExtensionPriority {
            if let file = files.first(where: {
                ($0 as NSString).pathExtension.lowercased() == ext
            }) {
                return systemDir.appendingPathComponent(file)
            }
        }
        throw NotificationSoundImportTestError.noSystemSoundFound
    }

    private func firstSystemSoundSelectionID(
        manager: NotificationSoundManager,
        fileManager: FileManager
    ) throws -> String {
        let source = try firstSystemSoundURL(fileManager: fileManager)
        let name = source.deletingPathExtension().lastPathComponent
        guard let option = manager.systemSounds.first(where: { $0.name == name }) else {
            throw NotificationSoundImportTestError.noSystemSoundFound
        }
        return option.id
    }

    private func stopAllPlayback(_ manager: NotificationSoundManager) {
        manager._testActiveSound()?.stop()
        manager.stopPreview()
        manager._testResetPlaybackState()
    }

    private func restore(_ defaults: UserDefaults, key: String, value: Any?) {
        if let value {
            defaults.set(value, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }

    private static let audioExtensionPriority = ["m4a", "aiff", "aif", "wav", "mp3", "caf"]
}

private enum NotificationSoundImportTestError: Error {
    case noSystemSoundFound
    case syntheticDecodeFailure
}
