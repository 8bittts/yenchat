import AppKit
import Foundation
import Testing
@testable import YEN

struct TerminalToastPayloadTests {
    @Test func sharedToastRoutingPreservesWindowAndMessagePolicies() {
        for (name, windowKey, messageKey) in [
            (Notification.Name.yenHotkeyDisabledToast,
             Notification.Name.yenHotkeyDisabledWindowNumberKey, Notification.Name.yenHotkeyDisabledMessageKey),
            (Notification.Name.yenLayoutStatusToast,
             Notification.Name.yenLayoutStatusWindowNumberKey, Notification.Name.yenLayoutStatusMessageKey),
            (Notification.Name.yenNewTabRefusedToast,
             Notification.Name.yenNewTabRefusedWindowNumberKey, Notification.Name.yenNewTabRefusedReasonKey),
        ] {
            let notification = Notification(name: name, userInfo: [
                windowKey: NSNumber(value: 17), messageKey: "  Message\n",
            ])
            #expect(TerminalToastPayload.message(from: notification, observedWindowNumbers: [17],
                windowNumberKey: windowKey, messageKey: messageKey) == "Message")
            #expect(TerminalToastPayload.message(from: notification, observedWindowNumbers: [18],
                windowNumberKey: windowKey, messageKey: messageKey) == nil)
            #expect(TerminalToastPayload.message(from: notification, observedWindowNumbers: [],
                windowNumberKey: windowKey, messageKey: messageKey) == nil)
            let blank = Notification(name: name, userInfo: [windowKey: 17, messageKey: " "])
            #expect(TerminalToastPayload.message(from: blank, observedWindowNumbers: [17],
                windowNumberKey: windowKey, messageKey: messageKey) == nil)
            let malformed = Notification(name: name, userInfo: [
                windowKey: NSNumber(value: 17.5), messageKey: "Message",
            ])
            #expect(TerminalToastPayload.message(from: malformed, observedWindowNumbers: [17],
                windowNumberKey: windowKey, messageKey: messageKey) == nil)
        }
    }

    @MainActor
    @Test func aRefusedTabReachesItsOwnWindowWithItsReason() {
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 100),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        for refusal in NewTabRefusal.allCases {
            var posts: [Notification] = []
            let observer = NotificationCenter.default.addObserver(
                forName: .yenNewTabRefusedToast, object: nil, queue: nil) { posts.append($0) }
            defer { NotificationCenter.default.removeObserver(observer) }

            refusal.post(in: nil)
            #expect(posts.isEmpty)
            refusal.post(in: window)
            #expect(posts.count == 1)
            let reason = posts.first.flatMap {
                TerminalToastPayload.message(from: $0, observedWindowNumbers: [window.windowNumber],
                    windowNumberKey: Notification.Name.yenNewTabRefusedWindowNumberKey,
                    messageKey: Notification.Name.yenNewTabRefusedReasonKey)
            }
            #expect(reason.flatMap(NewTabRefusal.init(rawValue:)) == refusal)
        }
    }

    @MainActor
    @Test func aWindowObjectWithoutAWindowNumberRoutesNowhere() {
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 100),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let notification = Notification(name: .yenHotkeyDisabledToast, object: window, userInfo: [
            Notification.Name.yenHotkeyDisabledMessageKey: "Message",
        ])
        #expect(TerminalToastPayload.message(from: notification, observedWindowNumbers: [window.windowNumber],
            windowNumberKey: Notification.Name.yenHotkeyDisabledWindowNumberKey,
            messageKey: Notification.Name.yenHotkeyDisabledMessageKey) == nil)
    }
}
