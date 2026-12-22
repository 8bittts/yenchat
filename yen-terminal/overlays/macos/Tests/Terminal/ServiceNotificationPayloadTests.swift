import Foundation
import Testing
import UserNotifications
@testable import YEN

struct ServiceNotificationPayloadTests {
    private let pane = UUID()

    @Test func aServicesMessageIsATitleABodyAndTheRouteItNames() {
        let cases: [(message: String, info: [String: String]?, title: String, body: String, route: ServiceNotificationRouteMetadata)] = [
            (
                "YEN Build\nzip finished", nil,
                "YEN Build", "zip finished", .init(schemaVersion: nil, service: nil, surfaceID: nil)
            ),
            (
                "\nBody only", nil,
                "YEN Terminal", "Body only", .init(schemaVersion: nil, service: nil, surfaceID: nil)
            ),
            (
                "YEN Build\nzip finished", ["schema_version": "1", "service": "build", "surface_id": pane.uuidString],
                "YEN Build", "zip finished", .init(schemaVersion: "1", service: "build", surfaceID: pane.uuidString)
            ),
            (
                "YEN Build\nzip finished", ["schema_version": "1", "service": "build", "surface_id": "not-a-uuid"],
                "YEN Build", "zip finished", .init(schemaVersion: "1", service: "build", surfaceID: nil)
            ),
        ]
        for sent in cases {
            let envelope = ServiceNotificationEnvelope.decode(
                from: Notification(name: Notification.Name("com.yenchat.yen.test"), object: sent.message, userInfo: sent.info),
                fallbackTitle: "YEN Terminal"
            )
            #expect(envelope == .init(title: sent.title, body: sent.body, routeMetadata: sent.route))
        }
    }

    @Test func aNotificationLeadsBackToThePaneItCameFrom() {
        let fromService = AppDelegate.buildServiceNotificationUserInfo(
            service: .build,
            routeMetadata: .init(schemaVersion: "1", service: "build", surfaceID: pane.uuidString)
        )
        let fromPane = AppDelegate.buildManagedSurfaceNotificationUserInfo(surfaceID: pane, requireFocus: false)
        // The inherited code decides with these 2 keys whether an active app shows the notification.
        #expect(fromPane["surface"] as? String == pane.uuidString)
        #expect(fromPane["requireFocus"] as? Bool == false)

        let cases: [([AnyHashable: Any], ServiceNotificationResponseRoutingDecision)] = [
            (fromService, .focusSurface(pane)), (fromPane, .focusSurface(pane)), ([:], .passthrough),
        ]
        for (existing, decision) in cases {
            let userInfo = AppDelegate.buildManagedNotificationUserInfo(service: .general, existingUserInfo: existing)
            #expect(userInfo[AppDelegate.serviceManagedSoundUserInfoKey] as? Bool == true)
            // macOS refuses a notification whose user info is no property list.
            #expect(PropertyListSerialization.propertyList(userInfo, isValidFor: .binary))
            #expect(
                ServiceNotificationResponseRouter.decision(
                    actionIdentifier: UNNotificationDefaultActionIdentifier, userInfo: userInfo
                ) == decision
            )
        }
    }

    /// YEN plays the one alert sound itself.
    @Test func anActiveAppShowsItsOwnNotificationWithoutTheSystemSound() {
        func adjusted(_ options: UNNotificationPresentationOptions, managed: Bool, banner: Bool) -> UNNotificationPresentationOptions {
            ServiceNotificationPresentationPolicy.adjustedForegroundOptions(
                options, isServiceManaged: managed, showBannerWhenFocused: banner
            )
        }
        #expect(adjusted([.sound], managed: true, banner: false) == [])
        #expect(adjusted([.sound], managed: true, banner: true) == [.banner])
        #expect(adjusted([.sound], managed: false, banner: true) == [.sound])
    }

    @Test func theSettingsRowNamesThePermissionAndWhatItsButtonDoes() {
        let cases: [(status: UNAuthorizationStatus, delivers: Bool, label: String, button: String, hint: String)] = [
            (.authorized, true, "Allowed", "Open Settings", "Opens notification settings"),
            (.provisional, true, "Allowed", "Open Settings", "Opens notification settings"),
            (.denied, false, "Blocked", "Open Settings", "Opens notification settings"),
            (.notDetermined, false, "Not Set", "Grant", "Requests notification permission"),
        ]
        for row in cases {
            #expect(NotificationAuthorizationStatusPolicy.allowsDelivery(row.status) == row.delivers, "\(row.label)")
            #expect(NotificationAuthorizationStatusPolicy.statusLabel(for: row.status) == row.label)
            #expect(NotificationAuthorizationStatusPolicy.actionTitle(for: row.status) == row.button, "\(row.label)")
            #expect(NotificationAuthorizationStatusPolicy.actionHint(for: row.status) == row.hint, "\(row.label)")
        }
    }

    /// Notifications that wait for permission replace an older one of the same kind.
    @Test func waitingNotificationsAreOfOneKindWhenOnlyTheirUUIDDiffers() {
        for (identifier, kind) in [
            ("yen-notification.build.11111111-1111-1111-1111-111111111111", "yen-notification.build"),
            ("com.yenchat.yen.build.completed", "com.yenchat.yen.build.completed"),
        ] {
            #expect(AppDelegate.pendingNotificationCoalescingKeyForTesting(identifier: identifier) == kind)
        }
    }

    @Test func theBellAsksForAttentionOnlyFromTheBackgroundAndObeysThePermission() {
        func bell(
            active: Bool, status: UNAuthorizationStatus = .authorized,
            allowed: UNNotificationSetting = .enabled, soundWhenFocused: Bool = false
        ) -> BellNotificationDecision {
            BellNotificationPolicy.decision(
                attentionEnabled: true, appIsActive: active, authorizationStatus: status,
                soundSetting: allowed, badgeSetting: allowed, soundWhenFocused: soundWhenFocused
            )
        }
        #expect(bell(active: false) == .init(requestAttention: true, playSound: true, setDockBadge: true))
        #expect(bell(active: false, status: .denied) == .init(requestAttention: true, playSound: false, setDockBadge: false))
        #expect(bell(active: false, allowed: .disabled) == .init(requestAttention: true, playSound: false, setDockBadge: false))
        #expect(bell(active: true) == .init(requestAttention: false, playSound: false, setDockBadge: false))
        #expect(bell(active: true, soundWhenFocused: true) == .init(requestAttention: false, playSound: true, setDockBadge: false))
    }

    /// The Notifications pane in Settings keeps the lasting record.
    @Test func aBlockedNotificationShowsOneToastInAVisibleTerminal() {
        func host(
            _ status: UNAuthorizationStatus = .denied, active: Bool = true, shown: Bool = false, terminal: Int? = 42
        ) -> Int? {
            NotificationsBlockedToastPolicy.hostWindowNumber(
                authorizationStatus: status, appIsActive: active, hasShownToast: shown, terminalWindowNumber: terminal
            )
        }
        #expect(host() == 42)
        #expect(host(shown: true) == nil)
        #expect(host(active: false) == nil)
        #expect(host(terminal: nil) == nil)
        for status: UNAuthorizationStatus in [.authorized, .provisional, .notDetermined] {
            #expect(host(status) == nil)
        }
    }

    @Test func terminalToastHostIsTheKeyThenMainTerminalWindowOnScreen() {
        let keyTerminal = TerminalToastHostCandidate(windowNumber: 1, isTerminalHost: true, isOnScreen: true)
        let mainTerminal = TerminalToastHostCandidate(windowNumber: 2, isTerminalHost: true, isOnScreen: true)
        let settings = TerminalToastHostCandidate(windowNumber: 3, isTerminalHost: false, isOnScreen: true)
        let hiddenTerminal = TerminalToastHostCandidate(windowNumber: 4, isTerminalHost: true, isOnScreen: false)

        #expect(TerminalToastHostPolicy.windowNumber(key: keyTerminal, main: mainTerminal) == 1)
        #expect(TerminalToastHostPolicy.windowNumber(key: settings, main: mainTerminal) == 2)
        #expect(TerminalToastHostPolicy.windowNumber(key: nil, main: mainTerminal) == 2)
        #expect(TerminalToastHostPolicy.windowNumber(key: settings, main: settings) == nil)
        #expect(TerminalToastHostPolicy.windowNumber(key: hiddenTerminal, main: nil) == nil)
        #expect(TerminalToastHostPolicy.windowNumber(key: nil, main: nil) == nil)
    }

    @Test func aNotificationWithoutAPaneOpensTheNearestTerminalWindow() {
        let cases: [(key: Bool, main: Bool, preferred: Bool, quick: Bool, target: NotificationFallbackWindowTarget)] = [
            (true, true, true, true, .keyTerminal),
            (false, true, true, true, .mainTerminal),
            (false, false, true, true, .preferredTerminal),
            (false, false, false, true, .quickTerminal),
            (false, false, false, false, .none),
        ]
        for windows in cases {
            #expect(
                NotificationFallbackWindowPolicy.target(
                    keyWindowIsTerminalHost: windows.key,
                    mainWindowIsTerminalHost: windows.main,
                    hasPreferredTerminalWindow: windows.preferred,
                    hasQuickTerminalWindow: windows.quick
                ) == windows.target
            )
        }
    }
}
