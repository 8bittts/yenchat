import AppKit
import Testing
import UserNotifications
@testable import YEN

struct ServiceNotificationResponseRoutingTests {
    @Test func onlyAClickOnANotificationWithAPaneFocusesThatPane() {
        let pane = UUID()
        let click = UNNotificationDefaultActionIdentifier
        let service = AppDelegate.routeServiceUserInfoKey
        let route = AppDelegate.routeSurfaceIDUserInfoKey
        let routed = [service: "build", route: pane.uuidString]
        let cases: [(action: String, userInfo: [AnyHashable: Any], decision: ServiceNotificationResponseRoutingDecision)] = [
            (click, routed, .focusSurface(pane)),
            (YEN.userNotificationActionShow, routed, .focusSurface(pane)),
            (UNNotificationDismissActionIdentifier, routed, .noop),
            ("custom-action", routed, .noop),
            (click, [service: "build"], .safeFallback),
            (click, [service: "build", route: "not-a-uuid"], .safeFallback),
            (click, [:], .passthrough),
            (click, [AppDelegate.serviceManagedSoundUserInfoKey: true], .passthrough),
        ]
        for response in cases {
            #expect(
                ServiceNotificationResponseRouter.decision(
                    actionIdentifier: response.action, userInfo: response.userInfo
                ) == response.decision,
                "\(response.action) \(response.userInfo)"
            )
        }
    }

    /// Focus and close remove the notifications a pane has recorded, as in Ghostty.
    @MainActor
    @Test func aPaneRecordsItsNotificationUntilItGainsFocus() throws {
        let app = try #require((NSApp.delegate as? AppDelegate)?.yen.app)
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 60"
        let pane = YEN.SurfaceView(app, baseConfig: config)
        // A new pane counts as focused until it is told otherwise.
        pane.focusDidChange(false)

        YEN.App.showDesktopNotification(pane, title: "Build", body: "Done")
        #expect(pane.notificationIdentifiers.count == 1)

        pane.focusDidChange(true)
        #expect(pane.notificationIdentifiers.isEmpty)
    }
}
