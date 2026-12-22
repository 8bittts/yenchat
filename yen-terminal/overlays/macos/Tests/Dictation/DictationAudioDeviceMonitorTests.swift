import AVFoundation
import CoreAudio
import Foundation
import Testing
@testable import YEN

@MainActor
struct DictationAudioDeviceMonitorTests {
    @Test func startIsIdempotent() {
        let monitor = DictationAudioDeviceMonitor { _ in }
        defer { monitor.stop() }

        #expect(monitor.start())
        // A second start must not double-register. Duplicate registrations would
        // fire the handler twice per change and leak one on teardown, because the
        // HAL removes listeners by block identity.
        #expect(monitor.start())
        #expect(monitor.isRunning)
    }

    @Test func stopIsSafeWhenNeverStarted() {
        let monitor = DictationAudioDeviceMonitor { _ in }
        monitor.stop()
        #expect(!monitor.isRunning)
    }

    @Test func stopThenStartReRegisters() {
        let monitor = DictationAudioDeviceMonitor { _ in }
        defer { monitor.stop() }

        #expect(monitor.start())
        monitor.stop()
        #expect(!monitor.isRunning)
        #expect(monitor.start())
        #expect(monitor.isRunning)
    }
}

@MainActor
struct DictationAudioEngineTapConfigurationTests {
    /// An engine that renders in memory and opens no device. Its microphone runs at
    /// `hardwareRate` while its node still hands out `nodeRate`, the state a real
    /// engine is in after it moves from the default microphone to a chosen one.
    private func engineWithoutHardware(hardwareRate: Double, nodeRate: Double) throws -> AVAudioEngine {
        let hardware = try #require(AVAudioFormat(standardFormatWithSampleRate: hardwareRate, channels: 1))
        let node = try #require(AVAudioFormat(standardFormatWithSampleRate: nodeRate, channels: 1))
        let engine = AVAudioEngine()
        try engine.enableManualRenderingMode(.offline, format: node, maximumFrameCount: 1024)
        #expect(engine.inputNode.setManualRenderingInputPCMFormat(hardware) { _ in nil })
        engine.connect(engine.inputNode, to: engine.mainMixerNode, format: node)
        return engine
    }

    /// AVFAudio refuses a tap whose rate is not the hardware's.
    @Test func captureFormatIsTheHardwareFormatWhenTheNodeHasAnotherOne() throws {
        let engine = try engineWithoutHardware(hardwareRate: 24000, nodeRate: 48000)
        try #require(engine.inputNode.outputFormat(forBus: 0).sampleRate == 48000)

        #expect(DictationMicrophone.captureFormat(of: engine).sampleRate == 24000)
    }

    /// The main run loop serves the hotkey event tap. While it waits, macOS turns the
    /// tap off, the press is lost, and the held keys reach the terminal.
    @Test func openingTheMicrophoneLeavesTheMainThreadFreeForTheHotkey() async throws {
        let servedByMain = DispatchSemaphore(value: 0)
        let served = try await DictationMicrophone.run { _ in
            DispatchQueue.main.async { servedByMain.signal() }
            return servedByMain.wait(timeout: .now() + 2) == .success
        }
        #expect(served)
    }

    @Test(.enabled(if: DictationTestPermissions.microphoneGranted, "Microphone not granted; engine binding needs it and prompting would block the run"))
    func configurationObserverIsRemovedOnTeardown() throws {
        let tap = DictationAudioEngineTap()
        let engine = AVAudioEngine()
        let format = engine.inputNode.outputFormat(forBus: 0)
        try #require(format.sampleRate > 0, "No usable input device on this machine")

        try tap.install(engine: engine, bufferSize: 1024, format: format) { _, _ in }

        var fired = 0
        tap.observeConfigurationChanges { fired += 1 }
        tap.teardown()

        // After teardown the observer must be gone. Posting the notification the
        // engine itself would post is the only way to prove removal actually
        // happened rather than assuming `teardown()` reached that branch.
        NotificationCenter.default.post(
            name: .AVAudioEngineConfigurationChange,
            object: engine
        )
        #expect(fired == 0)
    }

    /// The tap is the only audio source for both recognizers, so prove buffers
    /// arrive, in the format the tap was installed with.
    @Test(.enabled(if: DictationTestPermissions.microphoneGranted, "Microphone not granted; a running tap needs it and prompting would block the run"))
    func installedTapDeliversBuffersInTheInstalledFormat() async throws {
        let tap = DictationAudioEngineTap()
        let engine = AVAudioEngine()
        let format = engine.inputNode.outputFormat(forBus: 0)
        try #require(format.sampleRate > 0, "No usable input device on this machine")

        let (buffers, continuation) = AsyncStream<(sampleRate: Double, frames: AVAudioFrameCount)>.makeStream()
        try tap.install(engine: engine, bufferSize: 1024, format: format) { buffer, _ in
            continuation.yield((buffer.format.sampleRate, buffer.frameLength))
        }
        defer {
            tap.teardown()
            tap.clear()
        }
        engine.prepare()
        try engine.start()

        let timeout = Task {
            try? await Task.sleep(for: .seconds(5))
            continuation.finish()
        }
        defer { timeout.cancel() }
        var first: (sampleRate: Double, frames: AVAudioFrameCount)?
        for await buffer in buffers {
            first = buffer
            break
        }

        let delivered = try #require(first, "The tap delivered no buffer within 5 seconds")
        #expect(delivered.sampleRate == format.sampleRate)
        #expect(delivered.frames > 0)
    }

    @Test func observingWithoutAnInstalledEngineIsANoOp() {
        let tap = DictationAudioEngineTap()
        var fired = 0
        tap.observeConfigurationChanges { fired += 1 }

        NotificationCenter.default.post(
            name: .AVAudioEngineConfigurationChange,
            object: nil
        )
        #expect(fired == 0)
        #expect(!tap.isActive)
    }
}
