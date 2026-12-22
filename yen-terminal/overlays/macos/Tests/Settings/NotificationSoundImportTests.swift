import AVFoundation
import Foundation
import Testing
@testable import YEN

/// The alert sound. Glass is a sound that every macOS has.
@MainActor
@Suite(.serialized)
struct NotificationSoundImportTests {
    private let manager = NotificationSoundManager.shared

    private func withStoredSound(_ body: (UserDefaults, String) throws -> Void) rethrows {
        let defaults = UserDefaults.standard
        let key = NotificationSoundManager.soundKey
        let original = defaults.object(forKey: key)
        defer { defaults.set(original, forKey: key) }
        try body(defaults, key)
    }

    @Test func aStoredSoundIsReadTrimmedAndAnythingElseIsSilence() {
        withStoredSound { defaults, key in
            defaults.set("  system:Glass\n", forKey: key)
            #expect(manager.soundName() == "system:Glass")

            for stored in ["custom:Build%20Done", "bundled:Pack:Tone", "unknown-selection-shape", "", "system:"] {
                defaults.set(stored, forKey: key)
                #expect(manager.soundName() == "none", "\(stored)")
                #expect(!manager.resolveAndPlay(), "\(stored)")
                // Reading never rewrites what is stored.
                #expect(defaults.string(forKey: key) == stored)
            }
        }
    }

    @Test func choosingASoundStoresItsPlayableForm() {
        withStoredSound { defaults, key in
            manager.setSoundName("system:Glass")
            #expect(defaults.string(forKey: key) == "system:Glass")
            manager.setSoundName("system:no-such-sound")
            #expect(defaults.string(forKey: key) == "none")
        }
    }

    @Test func aPreviewOfNoSoundDoesNotPlay() {
        manager.stopPreview()
        for sound in ["none", "custom:retired-tone", "system:no-such-sound"] {
            manager.playPreview(soundName: sound)
            #expect(!manager.isPreviewPlaying, "\(sound)")
        }
    }

    /// Plays a real sound and stops it at once.
    @Test func anAlertStopsTheOneBeforeIt() throws {
        try withStoredSound { defaults, key in
            defaults.set("system:Glass", forKey: key)
            defer {
                manager._testActiveSound()?.stop()
                manager._testResetPlaybackState()
            }

            #expect(manager.resolveAndPlay())
            let first = try #require(manager._testActiveSound())
            #expect(manager.resolveAndPlay())

            #expect(manager._testActiveSound() !== first)
            #expect(!first.isPlaying)
        }
    }

    @Test(arguments: [true, false])
    func aSoundThatEndsClearsOnlyItsOwnState(_ finished: Bool) async throws {
        let glass = URL(fileURLWithPath: "/System/Library/Sounds/Glass.aiff")
        let old = try AVAudioPlayer(contentsOf: glass)
        let alert = try AVAudioPlayer(contentsOf: glass)
        let preview = try AVAudioPlayer(contentsOf: glass)
        manager._testInjectActiveSound(alert)
        manager._testInjectPreviewSound(preview)
        defer { manager._testResetPlaybackState() }
        @MainActor func end(_ player: AVAudioPlayer) async {
            if finished {
                manager.audioPlayerDidFinishPlaying(player, successfully: true)
            } else {
                manager.audioPlayerDecodeErrorDidOccur(player, error: nil)
            }
            // The callback clears the state in a main actor task; this one runs after it.
            await Task { @MainActor in }.value
        }

        await end(old)
        #expect(manager._testActiveSound() === alert)
        #expect(manager._testPreviewSound() === preview)
        #expect(manager.isPreviewPlaying)

        await end(preview)
        #expect(manager._testActiveSound() === alert)
        #expect(manager._testPreviewSound() == nil)
        #expect(!manager.isPreviewPlaying)

        await end(alert)
        #expect(manager._testActiveSound() == nil)
    }
}
