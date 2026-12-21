import AppKit
import Combine
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct DisabledFeatureToastTests {
    /// The disabled-feature toast is the only user-facing feedback (besides the
    /// beep) that a swallowed ⇧⌘B / ⇧⌘J did anything. Guard the emission contract:
    /// the notification name, the feature-named copy, and the window-number key
    /// TerminalView filters on — a drift in any of these silently breaks the toast.
    ///
    /// Subscribes via the same Combine publisher path TerminalView uses so the
    /// test exercises the real delivery surface (and avoids the @Sendable capture
    /// of a raw NotificationCenter observer block).
    @Test func postEmitsNamedNotificationWithFeatureCopyAndWindowNumberKey() throws {
        var received: Notification?
        let cancellable = NotificationCenter.default
            .publisher(for: .yenHotkeyDisabledToast)
            .sink { received = $0 }
        defer { cancellable.cancel() }

        DisabledFeatureToast.post(featureName: "Tab Sidebar")

        let userInfo = try #require(received?.userInfo)
        let message = userInfo[Notification.Name.yenHotkeyDisabledMessageKey] as? String
        #expect(message == "Tab Sidebar is off — enable it in Settings › General")
        // Window number is always present (falls back to 0 when no key/main window),
        // because TerminalView's observed-window filter reads it unconditionally.
        #expect(userInfo[Notification.Name.yenHotkeyDisabledWindowNumberKey] is Int)
        // The Open Settings action opens General, which holds the Workspace switches.
        #expect(userInfo[Notification.Name.yenHotkeyDisabledSettingsPaneKey] as? String == SettingsPane.general.rawValue)
        // The post must not retain a window — object is intentionally nil.
        #expect(received?.object == nil)
    }

    @Test func postCarriesTheNamedPaneAndTargetWindow() throws {
        var received: Notification?
        let cancellable = NotificationCenter.default
            .publisher(for: .yenHotkeyDisabledToast)
            .sink { received = $0 }
        defer { cancellable.cancel() }

        DisabledFeatureToast.post(
            message: NotificationsBlockedToastPolicy.message,
            settingsPane: .notifications,
            windowNumber: 42
        )

        let userInfo = try #require(received?.userInfo)
        #expect(userInfo[Notification.Name.yenHotkeyDisabledMessageKey] as? String == NotificationsBlockedToastPolicy.message)
        #expect(userInfo[Notification.Name.yenHotkeyDisabledSettingsPaneKey] as? String == "notifications")
        #expect(userInfo[Notification.Name.yenHotkeyDisabledWindowNumberKey] as? Int == 42)
    }

    @Test func postInterpolatesEachFeatureNameIntoTheSharedCopy() {
        var messages: [String] = []
        let cancellable = NotificationCenter.default
            .publisher(for: .yenHotkeyDisabledToast)
            .sink { note in
                if let message = note.userInfo?[Notification.Name.yenHotkeyDisabledMessageKey] as? String {
                    messages.append(message)
                }
            }
        defer { cancellable.cancel() }

        DisabledFeatureToast.post(featureName: "Scratchpad")
        DisabledFeatureToast.post(featureName: "Tab Sidebar")

        #expect(messages == [
            "Scratchpad is off — enable it in Settings › General",
            "Tab Sidebar is off — enable it in Settings › General",
        ])
    }

    @Test func sharedToastAnnouncementUsesMessageAndHighPriority() {
        let userInfo = MessageToastAccessibility.announcementUserInfo(
            "Tab Sidebar is off — enable it in Settings › General"
        )

        #expect(
            userInfo[.announcement] as? String
                == "Tab Sidebar is off — enable it in Settings › General"
        )
        #expect(
            userInfo[.priority] as? Int
                == NSAccessibilityPriorityLevel.high.rawValue
        )
    }

    @Test func actionableToastDismissalHonorsAssistiveNavigation() {
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: false,
            voiceOverEnabled: true,
            fullKeyboardAccessEnabled: true
        ) == 2)
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: true,
            voiceOverEnabled: false,
            fullKeyboardAccessEnabled: false
        ) == 8)
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: true,
            voiceOverEnabled: true,
            fullKeyboardAccessEnabled: false
        ) == nil)
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: true,
            voiceOverEnabled: false,
            fullKeyboardAccessEnabled: true
        ) == nil)
    }

    @Test func errorToastStaysAsLongAsAnActionableToast() {
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: false,
            isError: true,
            voiceOverEnabled: false,
            fullKeyboardAccessEnabled: false
        ) == MessageToastAccessibility.actionDelay)
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: false,
            isError: true,
            voiceOverEnabled: true,
            fullKeyboardAccessEnabled: true
        ) == MessageToastAccessibility.actionDelay)
        #expect(MessageToastAccessibility.autoDismissDelay(
            hasAction: false,
            isError: false,
            voiceOverEnabled: false,
            fullKeyboardAccessEnabled: false
        ) == MessageToastAccessibility.briefDelay)
        #expect(MessageToastAccessibility.actionDelay > MessageToastAccessibility.briefDelay)
    }
}
