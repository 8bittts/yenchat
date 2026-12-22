import AppKit
import Combine
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct DisabledFeatureToastTests {
    /// The user info that `TerminalView` reads to show the toast in one window.
    private func userInfo(of post: () -> Void) throws -> NSDictionary {
        var received: [Notification] = []
        let cancellable = NotificationCenter.default.publisher(for: .yenHotkeyDisabledToast).sink { received.append($0) }
        defer { cancellable.cancel() }
        post()
        #expect(received.count == 1)
        return try #require(received.first?.userInfo) as NSDictionary
    }

    /// A key press that does nothing beeps, and this toast is all that says why.
    @Test func aToastCarriesItsTextItsSettingsPaneAndItsWindow() throws {
        let blocked = try userInfo {
            DisabledFeatureToast.post(message: "Blocked", settingsPane: .notifications, windowNumber: 42)
        }
        #expect(blocked == [
            Notification.Name.yenHotkeyDisabledMessageKey: "Blocked",
            Notification.Name.yenHotkeyDisabledSettingsPaneKey: "notifications",
            Notification.Name.yenHotkeyDisabledWindowNumberKey: 42,
        ])

        let off = try userInfo { DisabledFeatureToast.post(featureName: "Tab Sidebar") }
        #expect(off[Notification.Name.yenHotkeyDisabledMessageKey] as? String
            == "Tab Sidebar is off — enable it in Settings › General")
        #expect(off[Notification.Name.yenHotkeyDisabledSettingsPaneKey] as? String == "general")
        #expect(off[Notification.Name.yenHotkeyDisabledWindowNumberKey] is Int)
    }

    @Test func voiceOverReadsTheToastAtOnce() {
        let userInfo = MessageToastAccessibility.announcementUserInfo("Tab Sidebar is off")
        #expect(userInfo[.announcement] as? String == "Tab Sidebar is off")
        #expect(userInfo[.priority] as? Int == NSAccessibilityPriorityLevel.high.rawValue)
    }

    /// A toast with a button waits for VoiceOver and Full Keyboard Access. An error has no
    /// close button, so it always goes, but late enough to read its reason.
    @Test func aToastStaysAsLongAsItsReaderNeeds() {
        for (voiceOver, keyboard) in [(false, false), (true, false), (false, true)] {
            func delay(hasAction: Bool, isError: Bool) -> TimeInterval? {
                MessageToastAccessibility.autoDismissDelay(
                    hasAction: hasAction, isError: isError,
                    voiceOverEnabled: voiceOver, fullKeyboardAccessEnabled: keyboard
                )
            }
            #expect(delay(hasAction: false, isError: false) == 2)
            #expect(delay(hasAction: false, isError: true) == 8)
            #expect(delay(hasAction: true, isError: false) == (voiceOver || keyboard ? nil : 8))
        }
    }
}
