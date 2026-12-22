import AVFoundation
import CoreAudio
import Foundation
import os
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
        try engine.connectNode(engine.inputNode, to: engine.mainMixerNode, format: node)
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

    /// A new engine on the default headset has already put it in call mode. Moving
    /// that engine to the same headset ends call mode, the headset changes its rate,
    /// and AVFAudio stops the engine. The engine here has no device to move to, so a
    /// move reports a fallback.
    @Test func aChosenMicrophoneThatIsTheDefaultIsNotBoundAgain() throws {
        let suite = "com.yenchat.yen.tests.dictationMicrophone.chosenDefault"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let chosen = try #require(DictationAudioDeviceResolver.inputDevices().first)
        DictationAudioDeviceStore.setSelectedUID(chosen.uid, defaults: defaults)
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)

        let kept = DictationInputDeviceBinder.apply(
            to: engine,
            alreadyRecordingFrom: chosen.objectID,
            defaults: defaults
        )
        #expect(kept == DictationInputDeviceBinding(deviceName: chosen.name, fallbackReason: nil))

        let moved = DictationInputDeviceBinder.apply(
            to: engine,
            alreadyRecordingFrom: chosen.objectID + 1,
            defaults: defaults
        )
        #expect(moved.didFallBack)
    }

    /// The press ended while an earlier start still waited for the headset.
    @Test func aCancelledStartNeverOpensTheMicrophone() async throws {
        let headset = DispatchSemaphore(value: 0)
        let opened = OSAllocatedUnfairLock(initialState: false)
        let first = Task { try await DictationMicrophone.run { _ in headset.wait() } }
        let second = Task { try await DictationMicrophone.run { _ in opened.withLock { $0 = true } } }
        second.cancel()
        headset.signal()

        try await first.value
        await #expect(throws: CancellationError.self) { try await second.value }
        #expect(!opened.withLock { $0 })
    }

    /// AVFAudio posts the change that YEN made itself, a bind to the chosen
    /// microphone, when the session can already record. It posts a real change only
    /// after it stopped the engine.
    @Test func onlyAStoppedEngineReportsADeviceChange() async throws {
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        let tap = DictationAudioEngineTap()
        try tap.install(
            engine: engine,
            bufferSize: 1024,
            format: DictationMicrophone.captureFormat(of: engine)
        ) { _, _ in }
        defer { tap.teardown() }
        var changes = 0
        tap.observeConfigurationChanges { changes += 1 }

        try engine.start()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        await settleMainActor()
        #expect(changes == 0)

        engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        await settleMainActor()
        #expect(changes == 1)
    }

    /// Lets the main-actor tasks that are already queued run.
    private func settleMainActor() async {
        for _ in 0..<10 { await Task.yield() }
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
