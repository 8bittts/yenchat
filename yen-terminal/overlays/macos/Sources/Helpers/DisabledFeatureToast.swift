#if os(macOS)
    import AppKit

    /// Centralizes the terminal toast whose Open Settings action opens a named
    /// Settings pane: the "this feature is off" toast shown when a user tries to
    /// invoke a disabled feature's toggle (⇧⌘B Tab Sidebar, ⇧⌘J Scratchpad —
    /// via the hotkey consume path in `AppDelegate` or the Command Palette entry
    /// that reaches each controller's `toggle()` guard), the blocked
    /// notifications toast, and the Dictation recovery toast. Keeping the copy and the notification in one place
    /// stops the swallow sites from drifting.
    ///
    /// `TerminalView` renders the toast via `.onReceive(.yenHotkeyDisabledToast)`
    /// filtered to the target window, so the post carries only the message, the
    /// pane and a window number (never the window itself — no retention).
    ///
    /// Left nonisolated (not `@MainActor`) so the `AppDelegate` event-monitor
    /// consume path — a synchronous nonisolated context, always delivered on the
    /// main thread — can call it, matching the original inline `NSApp` access.
    enum DisabledFeatureToast {
        static func message(featureName: String) -> String {
            "\(featureName) is off — enable it in Settings › \(SettingsPane.general.title)"
        }

        static func post(featureName: String) {
            post(
                message: message(featureName: featureName),
                settingsPane: .general,
                windowNumber: NSApp.keyWindow?.windowNumber ?? NSApp.mainWindow?.windowNumber ?? 0
            )
        }

        static func post(message: String, settingsPane: SettingsPane, windowNumber: Int) {
            NotificationCenter.default.post(
                name: .yenHotkeyDisabledToast,
                object: nil,
                userInfo: [
                    Notification.Name.yenHotkeyDisabledMessageKey: message,
                    Notification.Name.yenHotkeyDisabledSettingsPaneKey: settingsPane.rawValue,
                    Notification.Name.yenHotkeyDisabledWindowNumberKey: windowNumber,
                ]
            )
        }
    }
#endif
