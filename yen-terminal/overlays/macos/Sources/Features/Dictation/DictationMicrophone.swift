import AVFoundation

/// Opens the microphone for one dictation session.
enum DictationMicrophone {
    /// The audio hardware refused to start, as opposed to the speech model.
    struct StartError: Error {
        let underlying: any Error
    }

    /// Runs audio work that can wait for the hardware.
    @MainActor
    static func run<T: Sendable>(
        _ work: @escaping @Sendable (_ isCancelled: () -> Bool) throws -> T
    ) async throws -> T {
        try work { Task.isCancelled }
    }

    /// The format a tap on `engine`'s microphone must have.
    static func captureFormat(of engine: AVAudioEngine) -> AVAudioFormat {
        engine.inputNode.outputFormat(forBus: 0)
    }
}
