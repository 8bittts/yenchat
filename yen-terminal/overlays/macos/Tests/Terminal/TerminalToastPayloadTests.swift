import AppKit
import Combine
import Foundation
import Testing
@testable import YEN

struct TerminalToastPayloadTests {
    @Test func aToastShowsOnlyInTheWindowItNames() {
        let named: [String: Any] = ["window": NSNumber(value: 17), "message": "  Message\n"]
        let cases: [(userInfo: [String: Any], windows: Set<Int>, shown: String?)] = [
            (named, [17], "Message"),
            (named, [18], nil),
            (named, [], nil),
            (["window": 17, "message": " "], [17], nil),
            (["message": "Message"], [17], nil),
            // A fraction is never cut to the number of another window.
            (["window": NSNumber(value: 17.5), "message": "Message"], [17], nil),
        ]
        for toast in cases {
            #expect(
                TerminalToastPayload.message(
                    from: Notification(name: .yenHotkeyDisabledToast, userInfo: toast.userInfo),
                    observedWindowNumbers: toast.windows, windowNumberKey: "window", messageKey: "message"
                ) == toast.shown,
                "\(toast)"
            )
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
            let observer = NotificationCenter.default.publisher(for: .yenNewTabRefusedToast)
                .sink { posts.append($0) }
            defer { observer.cancel() }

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
}
