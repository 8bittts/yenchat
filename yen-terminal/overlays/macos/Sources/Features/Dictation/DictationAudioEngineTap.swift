    import Accelerate
    import AVFoundation
    import os

    /// Owns the dictation `AVAudioEngine` and its input-node tap lifecycle: the
    /// teardown (remove-tap-if-installed + stop-if-running), the
    /// `hasInstalledTap` bookkeeping, and the engine storage. The tap body
    /// stays with the recognizer and is passed in via `install`.
    ///
    /// `DictationMicrophone` hands one instance from its queue to the recognizer and
    /// takes it back to close it, so 2 threads never use it at once.
    final class DictationAudioEngineTap: @unchecked Sendable {
        private static let levelUpdateInterval: CFTimeInterval = 1.0 / 15.0
        private(set) var engine: AVAudioEngine?
        private var hasInstalledTap = false
        private let levelClock = OSAllocatedUnfairLock<CFTimeInterval>(initialState: 0)
        private var configurationObserver: NSObjectProtocol?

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

        /// Report a mid-session audio configuration change for the installed engine.
        ///
        /// macOS posts `AVAudioEngineConfigurationChange` when the bound device or its
        /// format changes under a running engine — pulling a USB microphone mid-
        /// sentence is the common case. The tap is already invalid at that point, so
        /// the recognizer stops the session and reports it rather than restarting on
        /// whichever device macOS fell back to. Splicing a second microphone into one
        /// transcript would silently change the audio source mid-sentence, which is
        /// the failure this feature exists to remove, not a recovery from it.
        ///
        /// The engine stops itself before it posts a real change. It also posts one
        /// about 100 ms after a microphone is bound, and by then this engine can
        /// already record from that microphone: a running engine changed nothing.
        ///
        /// Call after `install`. `teardown()` removes the observer.
        func observeConfigurationChanges(_ handler: @escaping @MainActor @Sendable () -> Void) {
            guard let engine, configurationObserver == nil else { return }
            configurationObserver = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange,
                object: engine,
                queue: .main
            ) { [weak engine] _ in
                guard engine?.isRunning != true else { return }
                Task { @MainActor in handler() }
            }
        }

        /// Remove the tap (if installed) and stop the engine (if running). Safe to
        /// call repeatedly and when nothing is installed. Guards against double-stop.
        func teardown() {
            if let configurationObserver {
                NotificationCenter.default.removeObserver(configurationObserver)
                self.configurationObserver = nil
            }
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
            levelClock.withLock { $0 = 0 }
        }
    }
