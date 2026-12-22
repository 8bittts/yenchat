import AppKit
import Foundation
import Testing
import YENKit
@testable import YEN

private typealias Fixtures = RemoteContractFixtures

/// Closing a remote pane ends only the local client; the session keeps
/// running on the other Mac, so no close path may warn that a process will be
/// killed. A local pane with a running process still asks. That question
/// belongs to 1 close at a time: a second close while it is open gets no
/// answer, and it must not end the process.
@MainActor
@Suite(.serialized)
struct RemoteCloseConfirmationTests {
    /// A local pane whose command keeps running, beside a remote pane.
    private func busyMixedTab() throws -> (controller: TerminalController, local: YEN.SurfaceView, remote: YEN.SurfaceView) {
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sh -c 'sleep 600; :'"
        return try Fixtures.mixedTab(local: config)
    }

    /// The engine's own answer, before YEN's close rule.
    private func engineNeedsConfirm(_ surface: YEN.SurfaceView) -> Bool {
        guard let handle = surface.surface else { return false }
        return yen_surface_needs_confirm_quit(handle)
    }

    private func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<60 where !condition() {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    @Test func aRemoteTabClosesWithoutAsking() async throws {
        let controller = try Fixtures.controller(Fixtures.markedConfig())
        let surface = try #require(controller.surfaceTree.first)
        await waitUntil { engineNeedsConfirm(surface) }
        // The engine sees a running process; YEN knows the session survives.
        #expect(engineNeedsConfirm(surface))
        #expect(!surface.needsConfirmQuit)
        #expect(controller.windowCanBeClosedWithoutConfirmation())
    }

    @Test func aMixedTabStillAsksForItsLocalProcess() async throws {
        let (controller, local, remote) = try busyMixedTab()
        await waitUntil { local.needsConfirmQuit && engineNeedsConfirm(remote) }

        #expect(local.needsConfirmQuit)
        #expect(engineNeedsConfirm(remote))
        #expect(!remote.needsConfirmQuit)
        #expect(!controller.windowCanBeClosedWithoutConfirmation())
        // A local pane with nothing running does not ask.
        #expect(!RemotePanes.closeNeedsConfirmation(paneID: local.id, engineNeedsConfirm: false))
    }

    @Test func closingARemotePaneDoesNotAskAndALocalBusyPaneDoes() async throws {
        let (controller, local, remote) = try busyMixedTab()
        let window = try #require(controller.window)
        await waitUntil { local.needsConfirmQuit }

        // The engine reports a live process for both; the remote pane goes at once.
        NotificationCenter.default.post(name: YEN.Notification.yenCloseSurface, object: remote, userInfo: ["process_alive": true])
        #expect(!controller.surfaceTree.contains(remote))
        #expect(window.attachedSheet == nil)

        // The local pane raises the "Close Terminal?" alert and stays until
        // the user answers.
        func alertPanels() -> [NSWindow] {
            NSApp.windows.filter { String(describing: type(of: $0)).contains("Alert") }
        }
        let before = Set(alertPanels().map(ObjectIdentifier.init))
        NotificationCenter.default.post(name: YEN.Notification.yenCloseSurface, object: local, userInfo: ["process_alive": true])
        await waitUntil { alertPanels().contains { !before.contains(ObjectIdentifier($0)) } }
        let raised = alertPanels().filter { !before.contains(ObjectIdentifier($0)) }
        #expect(raised.count == 1)
        try? await Task.sleep(for: .milliseconds(300))
        #expect(controller.surfaceTree.contains(local))
        // Cancel, which keeps the pane.
        for panel in raised {
            if let parent = panel.sheetParent {
                parent.endSheet(panel, returnCode: .alertSecondButtonReturn)
            } else {
                NSApp.stopModal(withCode: .alertSecondButtonReturn)
                panel.orderOut(nil)
            }
        }
    }

    // MARK: The answer to the question

    /// Answers the close question without a window or an alert.
    private final class AnsweredController: BaseTerminalController {
        var answer: NSApplication.ModalResponse?
        private(set) var questions = 0

        override func confirmCloseAsync(
            messageText: String,
            informativeText: String,
            confirmButtonTitle: String = "Close"
        ) async -> NSApplication.ModalResponse? {
            questions += 1
            return answer
        }
    }

    @Test func onlyAYesCloses() async throws {
        let app = try #require(NSApp.delegate as? AppDelegate)
        let answers: [(answer: NSApplication.ModalResponse?, closes: Int, meaning: Comment)] = [
            (.alertFirstButtonReturn, 1, "Close"),
            (.OK, 1, "no window to ask in"),
            (.alertSecondButtonReturn, 0, "Cancel"),
            (nil, 0, "the question of another close is open"),
        ]
        for (answer, expected, meaning) in answers {
            let controller = AnsweredController(app.yen, surfaceTree: .init())
            controller.answer = answer
            var closes = 0
            controller.confirmClose(messageText: "Close Tab?", informativeText: "") { closes += 1 }

            for _ in 0..<80 where controller.questions == 0 {
                try await Task.sleep(for: .milliseconds(50))
            }
            try #require(controller.questions == 1, meaning)
            // The close runs after the answer; leave it time to run when it should not.
            try await Task.sleep(for: .milliseconds(100))
            #expect(closes == expected, meaning)
        }
    }
}
