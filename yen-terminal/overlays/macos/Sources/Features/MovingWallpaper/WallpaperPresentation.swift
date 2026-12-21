import AppKit

@MainActor
enum WallpaperPresentation {
    /// VoiceOver does not read a changed hint, so the row's new state is announced.
    static func announce(_ message: String) {
        NSAccessibility.post(
            element: NSApp as Any,
            notification: .announcementRequested,
            userInfo: [
                .announcement: message,
                .priority: NSAccessibilityPriorityLevel.high.rawValue,
            ]
        )
    }
}
