import AVFoundation
import CoreAudio
import os

/// Opens and closes the microphone away from the main thread, one session at a time.
///
/// Creating an engine's input node can block for 3 seconds while AVFAudio waits for
/// a Bluetooth headset to change its format. The main run loop serves the hotkey
/// event tap, so there that wait makes macOS turn the tap off, and the held keys
/// reach the focused app.
enum DictationMicrophone {
    /// The audio hardware refused to start, as opposed to the speech model.
    struct StartError: Error {
        let underlying: any Error
    }

    /// A running microphone. Its tap is torn down only through `close`.
    struct Session: Sendable {
        let tap: DictationAudioEngineTap
        let binding: DictationInputDeviceBinding
    }

    static let queue = DispatchQueue(
        label: "com.yenchat.yen.dictation.microphone",
        qos: .userInitiated
    )

    /// Runs audio work that can wait for the hardware. Work that a cancelled start
    /// left in the queue never runs.
    static func run<T: Sendable>(
        _ work: @escaping @Sendable (_ isCancelled: () -> Bool) throws -> T
    ) async throws -> T {
        let cancelled = OSAllocatedUnfairLock(initialState: false)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                queue.async {
                    let isCancelled = { cancelled.withLock { $0 } }
                    continuation.resume(with: Result {
                        guard !isCancelled() else { throw CancellationError() }
                        return try work(isCancelled)
                    })
                }
            }
        } onCancel: {
            cancelled.withLock { $0 = true }
        }
    }

    /// Records from the selected microphone. `makeBlock` gets the format that each
    /// buffer will have, and `onChange` reports that the session lost its microphone.
    ///
    /// One read of the system default decides whether the engine needs a bind and
    /// which microphone the session started on. It comes before the engine exists, so
    /// a default that moves during the start fails the start.
    static func open(
        makeEngine: @escaping @Sendable () -> AVAudioEngine = { AVAudioEngine() },
        defaultDevice: @escaping @Sendable () throws -> AudioObjectID = {
            try DictationAudioDeviceResolver.defaultInputDeviceID()
        },
        defaults: UserDefaults = .standard,
        onAudioLevel: @escaping @Sendable (Float) -> Void,
        onChange: @escaping @MainActor @Sendable () -> Void,
        makeBlock: @escaping @Sendable (AVAudioFormat) throws -> @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void
    ) async throws -> Session {
        // `UserDefaults` is thread-safe, but the SDK does not mark it `Sendable`.
        nonisolated(unsafe) let defaults = defaults
        return try await run { isCancelled in
            let tap = DictationAudioEngineTap()
            do {
                let startDevice = try defaultDevice()
                let engine = makeEngine()
                let binding = DictationInputDeviceBinder.apply(
                    to: engine,
                    alreadyRecordingFrom: startDevice,
                    defaults: defaults
                )
                let format = captureFormat(of: engine)
                guard format.sampleRate > 0 else { throw DictationRecognizerError.noAudioInput }
                guard !isCancelled() else { throw CancellationError() }

                try tap.install(
                    engine: engine,
                    bufferSize: 4096,
                    format: format,
                    onAudioLevel: onAudioLevel,
                    block: makeBlock(format)
                )
                engine.prepare()
                try engine.start()
                guard tap.observeConfigurationChanges(
                    following: binding.followsSystemDefault ? startDevice : nil,
                    defaultDevice: { try? defaultDevice() },
                    onChange
                ) else { throw DictationRecognizerError.microphoneFailed }
                return Session(tap: tap, binding: binding)
            } catch {
                tap.teardown()
                switch error {
                case is CancellationError, DictationRecognizerError.noAudioInput: throw error
                default: throw StartError(underlying: error)
                }
            }
        }
    }

    static func close(_ tap: DictationAudioEngineTap) {
        queue.async {
            tap.teardown()
            tap.clear()
        }
    }

    /// The format a tap on `engine`'s microphone must have. The node's output format
    /// is not it: that one keeps the default microphone's rate after another
    /// microphone is bound.
    static func captureFormat(of engine: AVAudioEngine) -> AVAudioFormat {
        engine.inputNode.inputFormat(forBus: 0)
    }
}
