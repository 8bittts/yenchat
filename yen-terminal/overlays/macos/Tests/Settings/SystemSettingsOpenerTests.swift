import Foundation
import Testing
@testable import YEN

@MainActor
struct SystemSettingsOpenerTests {
    /// Opening a link succeeds whichever pane shows, so a changed link needs a look at System Settings.
    @Test func eachPaneKeepsItsLink() {
        let links = Dictionary(uniqueKeysWithValues: SystemSettingsOpener.Pane.allCases.map { ($0, $0.url?.absoluteString) })
        let privacy = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension"
        #expect(links == [
            .accessibilityDisplay: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?Display",
            .keyboardShortcuts: "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Shortcuts",
            .languages: "x-apple.systempreferences:com.apple.Localization-Settings.extension",
            .notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
            .privacy: privacy,
            .privacyAccessibility: privacy + "?Privacy_Accessibility",
            .privacyMicrophone: privacy + "?Privacy_Microphone",
            .privacyPhotos: privacy + "?Privacy_Photos",
            .privacySpeechRecognition: privacy + "?Privacy_SpeechRecognition",
            .soundInput: "x-apple.systempreferences:com.apple.Sound-Settings.extension?input",
        ])
    }

    @Test func dictationPermissionsOpenTheirOwnPrivacyList() {
        #expect(DictationController.PrivacyDestination.accessibility.pane == .privacyAccessibility)
        #expect(DictationController.PrivacyDestination.microphone.pane == .privacyMicrophone)
        #expect(DictationController.PrivacyDestination.speechRecognition.pane == .privacySpeechRecognition)
    }
}
