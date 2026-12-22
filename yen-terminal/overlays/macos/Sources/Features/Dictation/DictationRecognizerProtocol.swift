/// Why a recognizer could not start or stopped early.
enum DictationRecognizerError: Error, Equatable {
    /// No on-device model serves the current language on this Mac.
    case recognizerIsUnavailable
    case noAudioInput
    case foregroundActivationRequired
    case taskFailed
    /// macOS did not start the selected microphone.
    case microphoneFailed
    /// The bound microphone or its format changed mid-session, so the installed
    /// tap no longer matches the hardware.
    case audioDeviceChanged

    var message: String {
        switch self {
        case .recognizerIsUnavailable: return "No on-device speech model for this language"
        case .noAudioInput: return "No audio input device available"
        case .foregroundActivationRequired: return "Speech model install requires YEN in the foreground"
        case .taskFailed: return "Speech recognition task failed"
        case .microphoneFailed: return "Microphone did not start"
        case .audioDeviceChanged: return "Microphone changed during dictation"
        }
    }
}

/// Explicit stop payload so the controller can distinguish authoritative final text
/// from preview-only fallback candidates.
struct DictationRecognizerStopResult: Equatable {
    let finalText: String?
    let fallbackText: String?
    let stopMarkedAsFailure: Bool

    static let empty = Self(finalText: nil, fallbackText: nil, stopMarkedAsFailure: false)

    init(finalText: String?, fallbackText: String?, stopMarkedAsFailure: Bool = false) {
        self.finalText = finalText?.dictationNormalized()
        self.fallbackText = fallbackText?.dictationNormalized()
        self.stopMarkedAsFailure = stopMarkedAsFailure
    }
}

/// The recognizer seam of `DictationController`. `SpeechAnalyzerRecognizer`
/// is the one recognizer the app uses; the headless tests drive a fake.
@MainActor
protocol DictationRecognizerProtocol: AnyObject {
    /// Locale identifier associated with the most recent active/startup recognition session.
    /// Used for downstream locale-sensitive post-processing (for example translation source locale).
    var activeLocaleIdentifier: String { get }

    /// Which microphone the most recent session actually bound, and why it differs
    /// from the saved choice when it does, so a fallback to the built-in
    /// microphone is never silent.
    var inputDeviceBinding: DictationInputDeviceBinding { get }

    /// Start listening and transcribing live audio.
    /// - Parameters:
    ///   - onReady: Called on the main thread once the recognizer is actively capturing audio.
    ///   - onPartialResult: Called on the main thread with each partial transcription.
    ///   - onError: Called on the main thread if recognition fails.
    func startListening(
        onReady: (@MainActor @Sendable () -> Void)?,
        onAudioLevel: @MainActor @Sendable @escaping (Float) -> Void,
        onPartialResult: @MainActor @Sendable @escaping (String) -> Void,
        onError: (@MainActor @Sendable (DictationRecognizerError) -> Void)?
    )

    /// Stop listening and return the recognizer's authoritative final text plus
    /// any preview-only fallback candidate for failure paths.
    /// - Parameter completion: Called on the main thread with the stop result.
    func stopListening(completion: @MainActor @Sendable @escaping (DictationRecognizerStopResult) -> Void)

    /// Cancel current recognition without returning results.
    func cancel()

    /// Dictation is off: end every task and release what the next session would reuse.
    /// `cancel()` instead prepares the next session, so it is not enough here.
    func turnOff()

    /// Fast local readiness probe — returns the issue preventing startup, or nil if ready.
    func startupIssue() -> DictationRecognizerError?
}
