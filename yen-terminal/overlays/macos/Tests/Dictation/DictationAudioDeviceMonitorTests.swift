import AVFoundation
import CoreAudio
import Foundation
import os
import Speech
import Testing
@testable import YEN

/// Core Audio reports each change to every monitor, so 2 of these tests cannot run together.
@MainActor
@Suite(.serialized)
struct DictationAudioDeviceMonitorTests {
    /// A device that only this process sees, so nothing changes in Sound settings.
    private func addDevice(_ test: String = #function) throws -> AudioObjectID {
        let description: [String: Any] = [
            kAudioAggregateDeviceNameKey: "YEN Monitor Test",
            kAudioAggregateDeviceUIDKey: "com.yenchat.yen.tests.monitor.\(test)",
            kAudioAggregateDeviceIsPrivateKey: 1,
        ]
        var deviceID = AudioObjectID(kAudioObjectUnknown)
        try #require(AudioHardwareCreateAggregateDevice(description as CFDictionary, &deviceID) == noErr)
        return deviceID
    }

    /// Two registrations would report a change twice. `once` counts what the HAL really reports.
    @Test func aDeviceThatComesOrGoesIsReportedOnceWhileTheMonitorRuns() async throws {
        var once = 0, twice = 0
        let control = DictationAudioDeviceMonitor { _ in once += 1 }
        let monitor = DictationAudioDeviceMonitor { change in
            #expect(change == .deviceListChanged)
            twice += 1
        }
        defer {
            control.stop()
            monitor.stop()
        }
        /// Runs `change` and returns the new reports of each monitor.
        func reports(of change: () throws -> Void) async throws -> (once: Int, twice: Int) {
            let before = (once, twice)
            try change()
            for _ in 0..<500 where once == before.0 {
                try await Task.sleep(for: .milliseconds(10))
            }
            // Both monitors get one change together; a later copy has this long to come.
            try await Task.sleep(for: .milliseconds(100))
            return (once - before.0, twice - before.1)
        }
        #expect(control.start())
        #expect(monitor.start())
        #expect(monitor.start())

        var device = AudioObjectID(kAudioObjectUnknown)
        let added = try await reports { device = try addDevice() }
        #expect(added.once > 0)
        #expect(added.twice == added.once)

        monitor.stop()
        monitor.stop()
        let removed = try await reports { AudioHardwareDestroyAggregateDevice(device) }
        #expect(removed.once > 0)
        #expect(removed.twice == 0)

        #expect(monitor.start())
        let again = try await reports { device = try addDevice() }
        AudioHardwareDestroyAggregateDevice(device)
        #expect(again.once > 0)
        #expect(again.twice == again.once)
    }

    /// A report waits for the main actor, and the pane can close before it runs. Both
    /// monitors get one change while the main thread is busy, and the first one that
    /// hears of it stops the other.
    @Test func aReportThatStillWaitsWhenTheMonitorStopsIsDropped() async throws {
        var heard: Set<Int> = []
        var monitors: [DictationAudioDeviceMonitor] = []
        monitors = [0, 1].map { index in
            DictationAudioDeviceMonitor { _ in
                heard.insert(index)
                for (other, monitor) in monitors.enumerated() where other != index { monitor.stop() }
            }
        }
        defer {
            monitors.forEach { $0.stop() }
            monitors = []
        }
        for monitor in monitors { #expect(monitor.start()) }

        let device = try addDevice()
        defer { AudioHardwareDestroyAggregateDevice(device) }
        usleep(300_000)
        for _ in 0..<500 where heard.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(100))
        #expect(heard.count == 1)
    }

    /// The handler of a running monitor is in a list that lives as long as YEN.
    @Test func aDroppedMonitorIsReleasedWithItsHandler() {
        weak var monitor: DictationAudioDeviceMonitor?
        weak var heldByTheHandler: NSObject?
        do {
            let held = NSObject()
            let dropped = DictationAudioDeviceMonitor { _ in _ = held }
            #expect(dropped.start())
            (monitor, heldByTheHandler) = (dropped, held)
        }
        #expect(monitor == nil)
        #expect(heldByTheHandler == nil)
    }
}

@MainActor
struct DictationAudioEngineTapConfigurationTests {
    /// An engine that renders in memory and opens no device. Its microphone runs at
    /// `hardwareRate` while its node still hands out `nodeRate`, the state a real
    /// engine is in after it moves from the default microphone to a chosen one.
    private func engineWithoutHardware(
        hardwareRate: Double,
        nodeRate: Double,
        input: AVAudioPCMBuffer? = nil
    ) throws -> AVAudioEngine {
        let hardware = try #require(AVAudioFormat(standardFormatWithSampleRate: hardwareRate, channels: 1))
        let node = try #require(AVAudioFormat(standardFormatWithSampleRate: nodeRate, channels: 1))
        let engine = AVAudioEngine()
        try engine.enableManualRenderingMode(.offline, format: node, maximumFrameCount: 1024)
        #expect(engine.inputNode.setManualRenderingInputPCMFormat(hardware) { _ in input?.audioBufferList })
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

    /// A new engine on the default headset has already put it in call mode. Moving
    /// that engine to the same headset ends call mode, the headset changes its rate,
    /// and AVFAudio stops the engine. The engine here has no device to move to, so a
    /// move reports a fallback, and any other answer proves that nothing was moved.
    @Test func onlyAChosenMicrophoneThatIsNotTheDefaultIsBound() throws {
        let (defaults, chosen) = try defaultsWithAChosenMicrophone()
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        func binding(recordingFrom current: AudioObjectID) -> DictationInputDeviceBinding {
            DictationInputDeviceBinder.apply(to: engine, alreadyRecordingFrom: current, defaults: defaults)
        }

        #expect(binding(recordingFrom: chosen.objectID) == DictationInputDeviceBinding(deviceName: chosen.name, fallbackReason: nil))
        #expect(binding(recordingFrom: chosen.objectID + 1).fallbackReason?.contains(chosen.name) == true)

        DictationAudioDeviceStore.setSelectedUID("com.yenchat.yen.tests.unplugged", defaults: defaults)
        let unplugged = binding(recordingFrom: chosen.objectID)
        #expect(unplugged.deviceName == nil)
        #expect(unplugged.fallbackReason?.contains("not connected") == true)

        DictationAudioDeviceStore.setSelectedUID(nil, defaults: defaults)
        #expect(binding(recordingFrom: chosen.objectID) == .systemDefault)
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
    @Test func onlyAStoppedEngineReportsADeviceChangeUntilTeardown() async throws {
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
        try await settle()
        #expect(changes == 0)

        engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        try await settle()
        #expect(changes == 1)

        tap.teardown()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        try await settle()
        #expect(changes == 1)
    }

    /// A chosen microphone that is the default is not bound, so macOS moves the engine
    /// with the default. Both microphones have one format here, and the engine runs on.
    @Test func aSessionOnTheDefaultEndsWhenTheDefaultMoves() async throws {
        let (defaults, chosen) = try defaultsWithAChosenMicrophone()
        let systemDefault = OSAllocatedUnfairLock(initialState: chosen.objectID)
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        let changes = OSAllocatedUnfairLock(initialState: 0)
        let session = try await openWithoutHardware(engine, defaults: defaults, defaultDevice: { systemDefault.withLock { $0 } }) {
            changes.withLock { $0 += 1 }
        }
        defer { DictationMicrophone.close(session.tap) }
        #expect(session.binding.deviceName == chosen.name)
        #expect(session.binding.followsSystemDefault)

        let monitor = try #require(session.tap.defaultInputMonitor)
        monitor.onChange(.defaultInputChanged)
        try await settle()
        #expect(changes.withLock { $0 } == 0)

        systemDefault.withLock { $0 += 1 }
        monitor.onChange(.defaultInputChanged)
        try await settle()
        #expect(engine.isRunning)
        #expect(changes.withLock { $0 } == 1)

        DictationMicrophone.close(session.tap)
        try await settle()
        #expect(session.tap.defaultInputMonitor == nil)
        #expect(!monitor.isRunning)

        // The main thread can already be in the handler when the microphone's queue stops the monitor.
        monitor.onChange(.defaultInputChanged)
        try await settle()
        #expect(changes.withLock { $0 } == 1)
    }

    /// A handler that owned its tap would keep the tap, its engine and its monitor.
    @Test func aDroppedTapIsReleasedWithItsMonitor() throws {
        weak var tap: DictationAudioEngineTap?
        weak var monitor: DictationAudioDeviceMonitor?
        do {
            let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
            let dropped = DictationAudioEngineTap()
            try dropped.install(engine: engine, bufferSize: 1024, format: DictationMicrophone.captureFormat(of: engine)) { _, _ in }
            dropped.observeConfigurationChanges(following: 1) {}
            (tap, monitor) = (dropped, dropped.defaultInputMonitor)
            #expect(monitor?.isRunning == true)
        }
        #expect(tap == nil)
        #expect(monitor == nil)
    }

    @Test func aDefaultThatMovesDuringTheStartFailsTheStart() async throws {
        let (defaults, chosen) = try defaultsWithAChosenMicrophone()
        let reads = OSAllocatedUnfairLock(initialState: AudioObjectID(0))
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)

        await #expect(throws: DictationMicrophone.StartError.self) {
            try await openWithoutHardware(engine, defaults: defaults, defaultDevice: {
                reads.withLock { read in
                    defer { read += 1 }
                    return chosen.objectID + read
                }
            }) {}
        }
        #expect(!engine.isRunning)
    }

    /// A chosen microphone that is not the default needs a bind. This engine has no
    /// device to move to, so it stays on the default and must say so.
    @Test func aFailedBindIsReportedAndFollowsTheDefault() async throws {
        let (defaults, chosen) = try defaultsWithAChosenMicrophone()
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        let session = try await openWithoutHardware(engine, defaults: defaults, defaultDevice: { chosen.objectID + 1 }) {}
        defer { DictationMicrophone.close(session.tap) }

        #expect(session.binding.fallbackReason != nil)
        #expect(session.binding.deviceName == nil)
        #expect(session.binding.followsSystemDefault)
        #expect(session.tap.defaultInputMonitor != nil)
    }

    /// The system default is not the microphone of a bound session.
    @Test func aBoundSessionIgnoresTheSystemDefault() async throws {
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        let tap = DictationAudioEngineTap()
        try tap.install(engine: engine, bufferSize: 1024, format: DictationMicrophone.captureFormat(of: engine)) { _, _ in }
        defer { tap.teardown() }
        try engine.start()
        var changes = 0

        #expect(tap.observeConfigurationChanges(following: nil, defaultDevice: { 1 }) { changes += 1 })
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        try await settle()
        #expect(changes == 0)
        #expect(tap.defaultInputMonitor == nil)
    }

    /// A headset can take its new rate after the bind. A tap with the old rate records
    /// nothing, so neither the start nor a running session may go on with it.
    @Test func aRateChangeAfterTheBindNeverLeavesASilentSession() async throws {
        let headset = try #require(AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1))
        let engine = try engineWithoutHardware(hardwareRate: 48000, nodeRate: 48000)
        let tap = DictationAudioEngineTap()
        try tap.install(engine: engine, bufferSize: 1024, format: DictationMicrophone.captureFormat(of: engine)) { _, _ in }
        defer { tap.teardown() }
        #expect(engine.inputNode.setManualRenderingInputPCMFormat(headset) { _ in nil })
        try engine.start()
        try #require(DictationMicrophone.captureFormat(of: engine).sampleRate == 24000)
        var changes = 0

        #expect(!tap.observeConfigurationChanges { changes += 1 })
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine)
        try await settle()
        #expect(changes == 1)
    }

    /// Each test has its own suite, because tests of one suite can run at the same time.
    private func defaultsWithAChosenMicrophone(_ test: String = #function) throws -> (UserDefaults, DictationAudioDevice) {
        let suite = "com.yenchat.yen.tests.dictationMicrophone.\(test.prefix { $0 != "(" })"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let chosen = try #require(DictationAudioDeviceResolver.inputDevices().first)
        DictationAudioDeviceStore.setSelectedUID(chosen.uid, defaults: defaults)
        return (defaults, chosen)
    }

    private func openWithoutHardware(
        _ engine: AVAudioEngine,
        defaults: UserDefaults,
        defaultDevice: @escaping @Sendable () throws -> AudioObjectID,
        onChange: @escaping @MainActor @Sendable () -> Void
    ) async throws -> DictationMicrophone.Session {
        try await DictationMicrophone.open(
            makeEngine: { engine },
            defaultDevice: defaultDevice,
            defaults: defaults,
            onAudioLevel: { _ in },
            onChange: onChange,
            block: { _, _ in }
        )
    }

    /// Lets the work that is already queued run, first on the microphone's queue and
    /// then on the main actor.
    private func settle() async throws {
        try await DictationMicrophone.run { _ in }
        for _ in 0..<10 { await Task.yield() }
    }

    /// The tap is the only audio source for both recognizers and for the level meter.
    @Test func aRunningTapDeliversTheMicrophoneInItsFormat() async throws {
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1))
        let voice = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
        voice.frameLength = 1024
        let samples = try #require(voice.floatChannelData)
        for frame in 0..<1024 { samples[0][frame] = 0.5 }
        let engine = try engineWithoutHardware(hardwareRate: 24000, nodeRate: 24000, input: voice)
        let (heard, delivered) = AsyncStream<(rate: Double, sample: Float)>.makeStream()
        let (levels, metered) = AsyncStream<Float>.makeStream()
        let tap = DictationAudioEngineTap()
        try tap.install(
            engine: engine,
            bufferSize: 1024,
            format: format,
            onAudioLevel: { metered.yield($0) }
        ) { buffer, _ in
            delivered.yield((buffer.format.sampleRate, buffer.floatChannelData?[0][Int(buffer.frameLength) - 1] ?? 0))
        }
        defer { tap.teardown() }
        try engine.start()

        let output = try #require(AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 1024))
        for _ in 0..<24 { _ = try engine.renderOffline(1024, to: output) }
        let timeout = Task {
            try? await Task.sleep(for: .seconds(5))
            delivered.finish()
            metered.finish()
        }
        defer { timeout.cancel() }

        let first = try #require(await heard.first { _ in true }, "The tap delivered no buffer within 5 seconds")
        #expect(first == (24000, 0.5))
        #expect(await levels.first { _ in true } == DictationAudioEngineTap.normalizedAudioLevel(buffer: voice))
    }

    /// What the recognizer hears of one second of a tone on the first input of a
    /// microphone with `channels` inputs.
    private func recognizerInput(channels: UInt32) async throws -> [AnalyzerInput] {
        let microphone = AVAudioFormat(
            standardFormatWithSampleRate: 48000,
            channelLayout: try #require(AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | channels))
        )
        let analyzer = try #require(AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true
        ))
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        let block = SpeechAnalyzerRecognizer.analyzerInputBlock(
            format: analyzer,
            continuation: continuation,
            onFailure: { Issue.record("The conversion failed") }
        )

        for start in stride(from: 0, to: 48000, by: 4800) {
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: microphone, frameCapacity: 4800))
            buffer.frameLength = 4800
            let samples = try #require(buffer.floatChannelData)
            for frame in 0..<4800 {
                samples[0][frame] = Float(sin(2 * .pi * 440 * Double(start + frame) / 48000)) * 0.5
            }
            block(buffer, AVAudioTime(sampleTime: AVAudioFramePosition(start), atRate: 48000))
        }
        continuation.finish()
        return await stream.reduce(into: []) { $0.append($1) }
    }

    /// An audio interface has more inputs than one voice needs. The voice is on the
    /// first one, which the level meter shows as well.
    @diagnose(DeprecatedDeclaration, as: ignored, reason: "Speech has no other way to read the samples of an input")
    @Test(arguments: [1, 2, 4, 8] as [UInt32])
    func theFirstInputOfEveryMicrophoneIsHeard(channels: UInt32) async throws {
        var peak: Int16 = 0
        for input in try await recognizerInput(channels: channels) {
            let buffer = input.buffer
            let samples = try #require(buffer.int16ChannelData)
            for frame in 0..<Int(buffer.frameLength) { peak = max(peak, samples[0][frame]) }
        }
        #expect(peak > Int16.max / 3)
    }

    /// Nothing flushes the converter at the release of the keys, so what it holds back is
    /// the end of the last word.
    @Test func theEndOfAPhraseReachesTheRecognizer() async throws {
        let heard = try await recognizerInput(channels: 1).reduce(0) { $0 + $1.bufferDuration.seconds }
        #expect(heard > 0.995)
    }
}
