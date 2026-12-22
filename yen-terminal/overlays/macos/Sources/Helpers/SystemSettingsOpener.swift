import Cocoa

/// Opens System Settings at one of the panes YEN refers to.
enum SystemSettingsOpener {
    enum Pane: String, CaseIterable {
        case accessibilityDisplay = "com.apple.Accessibility-Settings.extension?Display"
        case keyboardShortcuts = "com.apple.Keyboard-Settings.extension?Shortcuts"
        case languages = "com.apple.Localization-Settings.extension"
        case notifications = "com.apple.Notifications-Settings.extension"
        case privacy = "com.apple.settings.PrivacySecurity.extension"
        case privacyAccessibility = "com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"
        case privacyMicrophone = "com.apple.settings.PrivacySecurity.extension?Privacy_Microphone"
        case privacyPhotos = "com.apple.settings.PrivacySecurity.extension?Privacy_Photos"
        case privacySpeechRecognition = "com.apple.settings.PrivacySecurity.extension?Privacy_SpeechRecognition"
        case soundInput = "com.apple.Sound-Settings.extension?input"

        var url: URL? { URL(string: "x-apple.systempreferences:" + rawValue) }
    }

    @MainActor
    static func open(_ pane: Pane) {
        guard let url = pane.url, NSWorkspace.shared.open(url) else { return }
        activateSystemSettingsIfRunning()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            activateSystemSettingsIfRunning()
        }
    }

    private static func activateSystemSettingsIfRunning() {
        if let settingsApp = NSRunningApplication.runningApplications(
            withBundleIdentifier: "com.apple.systempreferences"
        ).first {
            // Activation is cooperative: YEN hands its active status to System
            // Settings, then asks System Settings to take it.
            NSApp.yieldActivation(to: settingsApp)
            settingsApp.activate(from: .current, options: [.activateAllWindows])
        }
    }
}
