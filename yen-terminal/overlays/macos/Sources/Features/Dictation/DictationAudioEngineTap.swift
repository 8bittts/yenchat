    import Accelerate
    import AVFoundation
    import os

    /// Owns the dictation `AVAudioEngine` and its input-node tap lifecycle: the
    /// teardown (remove-tap-if-installed + stop-if-running), the
    /// `hasInstalledTap` bookkeeping, and the engine storage. The tap body
    /// stays with the recognizer and is passed in via `install`.
    ///
    /// Only `DictationMicrophone`'s queue uses an instance. The recognizer holds it to
    /// hand it back to `DictationMicrophone.close`.
    final class DictationAudioEngineTap: @unchecked Sendable {
        private static let levelUpdateInterval: CFTimeInterval = 1.0 / 15.0
        private(set) var engine: AVAudioEngine?
        private var hasInstalledTap = false
        private let levelClock = OSAllocatedUnfairLock<CFTimeInterval>(initialState: 0)
        private var configurationObserver: NSObjectProtocol?
        private(set) var defaultInputMonitor: DictationAudioDeviceMonitor?
        private var format: AVAudioFormat?

        /// True once an engine is installed and not yet cleared — the recognizer
        /// uses this as its "audio pipeline active" sentinel.
        var isActive: Bool { engine != nil }

        /// Install `block` as an input tap on `engine`'s input node and take
        /// ownership of the engine. Callers prepare/start the engine themselves
        /// (the analyzer path interleaves other async setup around this).
        ///
        /// Throws when the node rejects the tap, for example a format that does
        /// not match the bound device. The engine is not taken in that case.
        /// The tap hands over a read-only buffer; `block` gets its own copy,
        /// because the converter takes an `AVAudioPCMBuffer`.
        func install(
            engine: AVAudioEngine,
            bufferSize: AVAudioFrameCount,
            format: AVAudioFormat,
            onAudioLevel: (@Sendable (Float) -> Void)? = nil,
            block: @escaping @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void
        ) throws {
            let levelClock = levelClock
            levelClock.withLock { $0 = 0 }
            try engine.inputNode.installAudioTap(
                onBus: 0,
                bufferSize: bufferSize,
                format: format
            ) { readOnlyBuffer, time in
                let buffer = AVAudioPCMBuffer(copying: readOnlyBuffer)
                if let onAudioLevel, Self.isLevelUpdateDue(levelClock) {
                    onAudioLevel(Self.normalizedAudioLevel(buffer: buffer))
                }
                block(buffer, time)
            }
            hasInstalledTap = true
            self.engine = engine
            self.format = format
        }

        /// True at most once per `levelUpdateInterval`. The tap calls this off
        /// the main thread, so the clock sits behind a lock.
        private static func isLevelUpdateDue(_ clock: OSAllocatedUnfairLock<CFTimeInterval>) -> Bool {
            let now = CACurrentMediaTime()
            return clock.withLock { last in
                guard now - last >= levelUpdateInterval else { return false }
                last = now
                return true
            }
        }

        static func normalizedAudioLevel(buffer: AVAudioPCMBuffer) -> Float {
            guard buffer.frameLength > 0,
                  let channelData = buffer.floatChannelData else { return 0 }

            var rootMeanSquare: Float = 0
            vDSP_rmsqv(
                channelData[0],
                1,
                &rootMeanSquare,
                vDSP_Length(buffer.frameLength)
            )
            let decibels = 20 * log10(max(rootMeanSquare, 0.000_01))
            return min(max((decibels + 50) / 50, 0), 1)
        }

        /// Reports once this session no longer records what it started with, so that one
        /// transcript never holds 2 microphones. The recognizer stops the session.
        ///
        /// AVFAudio promises to stop the engine only for a new sample rate or channel
        /// count. An engine that follows the system default can move to a microphone
        /// with an equal format, so `followedDevice`, the default that the session
        /// started on, is compared as well. Pass `nil` for a bound engine.
        ///
        /// AVFAudio also posts a notice about 100 ms after a bind, when the session can
        /// already record. That one changed nothing and is ignored.
        ///
        /// Call after `install`. Returns `false` when a change came before this call.
        /// `teardown()` ends it.
        @discardableResult
        func observeConfigurationChanges(
            following followedDevice: AudioObjectID? = nil,
            defaultDevice: @escaping @Sendable () -> AudioObjectID? = {
                try? DictationAudioDeviceResolver.defaultInputDeviceID()
            },
            _ handler: @escaping @MainActor @Sendable () -> Void
        ) -> Bool {
            guard let engine, configurationObserver == nil else { return false }
            let isIntact = { [weak self] in
                guard let self, self.isRecordingInTheTapFormat else { return false }
                return followedDevice == nil || defaultDevice() == followedDevice
            }
            // The notice arrives on a queue of the engine, which must not be freed there.
            let check = { @Sendable [weak self] in
                DictationMicrophone.queue.async {
                    guard self?.configurationObserver != nil, !isIntact() else { return }
                    Task { @MainActor in handler() }
                }
            }
            configurationObserver = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange,
                object: engine,
                queue: nil
            ) { _ in check() }

            if followedDevice != nil {
                let monitor = DictationAudioDeviceMonitor { _ in check() }
                guard monitor.start() else { return false }
                defaultInputMonitor = monitor
            }
            return isIntact()
        }

        private var isRecordingInTheTapFormat: Bool {
            guard let engine, let format, engine.isRunning else { return false }
            let hardware = DictationMicrophone.captureFormat(of: engine)
            return hardware.sampleRate == format.sampleRate
                && hardware.channelCount == format.channelCount
        }

        /// Remove the tap (if installed) and stop the engine (if running). Safe to
        /// call repeatedly and when nothing is installed. Guards against double-stop.
        func teardown() {
            if let configurationObserver {
                NotificationCenter.default.removeObserver(configurationObserver)
                self.configurationObserver = nil
            }
            defaultInputMonitor?.stop()
            defaultInputMonitor = nil
            if hasInstalledTap {
                engine?.inputNode.removeTap(onBus: 0)
                hasInstalledTap = false
            }
            if engine?.isRunning == true {
                engine?.stop()
            }
        }

        /// Release the engine reference. Call from `reset()` after `teardown()`.
        func clear() {
            engine = nil
            format = nil
            levelClock.withLock { $0 = 0 }
        }
    }
