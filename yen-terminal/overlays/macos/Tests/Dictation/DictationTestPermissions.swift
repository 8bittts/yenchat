import AVFoundation

/// The microphone of an engine asks for the grant when it is absent. That prompt is
/// modal, stops the run and takes the focus, so a test that opens the microphone
/// checks here first and skips with a reason.
enum DictationTestPermissions {
    static var microphoneGranted: Bool {
        AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    }
}
