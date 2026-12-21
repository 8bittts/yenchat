import Foundation

// YEN-specific notification extensions not present in upstream.
// These are used by our overlay features (config reload, hotkey and layout toasts).

enum YENDistributedNotificationIdentifier {
    static let build = "com.yenchat.yen.buildNotification"
    static let agentWorkingDirectory = "com.yenchat.yen.agentWorkingDirectory"
}

extension Notification.Name {
    /// Shared distributed-notification name for build notifications from hooks.
    static let yenBuildNotification = Notification.Name(YENDistributedNotificationIdentifier.build)

    /// Shared distributed-notification name for `yen pane cwd` agent working-directory reports.
    static let yenAgentWorkingDirectory = Notification.Name(YENDistributedNotificationIdentifier.agentWorkingDirectory)

    /// Configuration was reloaded (via signal, menu action, or Settings panel). Shows toast notification.
    static let yenConfigDidReload = Notification.Name("com.yenchat.yen.configDidReload")

    /// A disabled-feature toggle hotkey (⇧⌘B / ⇧⌘J) was pressed and swallowed
    /// because the feature is off, or macOS blocked a notification. Shows a toast
    /// with an Open Settings action (`DisabledFeatureToast`).
    static let yenHotkeyDisabledToast = Notification.Name("com.yenchat.yen.hotkeyDisabledToast")

    /// `String`: toast copy naming what is off and the pane that changes it.
    static let yenHotkeyDisabledMessageKey = "YENHotkeyDisabledMessage"

    /// `String`: `SettingsPane` raw value that the toast's Open Settings action opens.
    static let yenHotkeyDisabledSettingsPaneKey = "YENHotkeyDisabledSettingsPane"

    /// `Int`: target window number for the disabled-hotkey toast presentation.
    static let yenHotkeyDisabledWindowNumberKey = "YENHotkeyDisabledWindowNumber"

    /// A tab cannot open in the named window. Shows a toast with the step that
    /// works there (`NewTabRefusal`).
    static let yenNewTabRefusedToast = Notification.Name("com.yenchat.yen.newTabRefusedToast")

    /// `String`: `NewTabRefusal` raw value.
    static let yenNewTabRefusedReasonKey = "YENNewTabRefusedReason"

    /// `Int`: target window number for the refused-tab toast presentation.
    static let yenNewTabRefusedWindowNumberKey = "YENNewTabRefusedWindowNumber"

    /// A layout preset was applied, rejected, or needs confirmation while the Settings
    /// window is CLOSED. Every `applyLayout` status used to render only in the Settings
    /// footer, so applying a layout from the File menu, a hotkey, or the command palette
    /// produced no feedback at all — on success or on any failure path.
    static let yenLayoutStatusToast = Notification.Name("com.yenchat.yen.layoutStatusToast")

    /// `String`: toast copy for the layout status.
    static let yenLayoutStatusMessageKey = "YENLayoutStatusMessage"

    /// `Int`: target window number for the layout status toast presentation.
    static let yenLayoutStatusWindowNumberKey = "YENLayoutStatusWindowNumber"

    /// `String`: `LayoutStatusSeverity` raw value, so the toast reads the same as the
    /// Settings footer would have (an error must not look like a success).
    static let yenLayoutStatusSeverityKey = "YENLayoutStatusSeverity"
}
