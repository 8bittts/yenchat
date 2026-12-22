import AVFoundation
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

    private static let queue = DispatchQueue(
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
    /// buffer will have.
    static func open(
        onAudioLevel: @escaping @Sendable (Float) -> Void,
        makeBlock: @escaping @Sendable (AVAudioFormat) throws -> @Sendable (AVAudioPCMBuffer, AVAudioTime) -> Void
    ) async throws -> Session {
        try await run { isCancelled in
            let engine = AVAudioEngine()
            // The input node opens the default microphone, so read which one that is
            // after the node exists: a later change of the default stops the engine.
            _ = engine.inputNode
            let binding = DictationInputDeviceBinder.apply(
                to: engine,
                alreadyRecordingFrom: try? DictationAudioDeviceResolver.defaultInputDeviceID()
            )
            let format = captureFormat(of: engine)
            guard format.sampleRate > 0 else { throw DictationRecognizerError.noAudioInput }
            guard !isCancelled() else { throw CancellationError() }

            let tap = DictationAudioEngineTap()
            do {
                try tap.install(
                    engine: engine,
                    bufferSize: 4096,
                    format: format,
                    onAudioLevel: onAudioLevel,
                    block: makeBlock(format)
                )
                engine.prepare()
                try engine.start()
            } catch {
                tap.teardown()
                throw StartError(underlying: error)
            }
            return Session(tap: tap, binding: binding)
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
