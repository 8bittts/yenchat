import AppKit
import Foundation
import ServiceManagement
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsGeneralStateTests {
    @Test func aBackgroundImageThatGoesMissingReachesThePreview() throws {
        let controller = SettingsController.shared
        let originalBackgroundImagePath = controller.backgroundImagePath
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-general-settings-state-\(UUID().uuidString)", isDirectory: true)
        let configURL = tempRoot.appendingPathComponent("config.yen", isDirectory: false)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        try "font-size = 14\n".write(to: configURL, atomically: true, encoding: .utf8)
        let imageURL = try makeTestImage(named: "appearance.png", in: tempRoot)
        SettingsController._testSetConfigPathOverride(configURL.path)
        defer {
            controller.backgroundImagePath = originalBackgroundImagePath
            SettingsController._testSetConfigPathOverride(nil)
            try? FileManager.default.removeItem(at: tempRoot)
        }

        controller.backgroundImagePath = imageURL.path
        #expect(controller.hasBackgroundImage)
        #expect(controller.backgroundImageDisplayTitle == "appearance.png")
        let preview = SettingsObservationProbe {
            _ = controller.backgroundImagePreview
            _ = controller.backgroundImageIssueDescription
        }

        // The same path is written again after the file is gone.
        try FileManager.default.removeItem(at: imageURL)
        controller.backgroundImagePath = imageURL.path

        #expect(preview.wasTold)
        #expect(controller.backgroundImageIssueDescription == "File missing. Replace or remove it.")
    }

    /// `SMAppService` posts no change, so the pane depends on the model saying
    /// "read it again" when the General pane comes on screen.
    @Test func openAtLoginIsReadAgainWhenTheGeneralPaneComesOnScreen() {
        let controller = SettingsController.shared
        let originalLoginItem = controller.loginItemService
        let loginItem = FakeLoginItemService(status: .notRegistered)
        reset(controller)
        defer {
            controller.loginItemService = originalLoginItem
            reset(controller)
        }
        controller.loginItemService = loginItem
        controller.show(pane: .shortcuts)
        #expect(!controller.launchAtLogin)

        let row = SettingsObservationProbe {
            _ = controller.launchAtLogin
            _ = controller.launchAtLoginNeedsApproval
        }
        // The user turned the login item on in System Settings.
        loginItem.status = .requiresApproval
        #expect(!row.wasTold)

        controller.selectedSettingsPane = .general

        #expect(row.wasTold)
        #expect(controller.launchAtLogin)
        #expect(controller.launchAtLoginNeedsApproval)
    }

    /// The login item status is a system call. Only the General pane shows it,
    /// so a switch between other panes must not ask for it.
    @Test func onlyTheGeneralPaneAsksTheSystemForTheLoginItem() {
        let controller = SettingsController.shared
        let originalLoginItem = controller.loginItemService
        let loginItem = FakeLoginItemService(status: .enabled)
        reset(controller)
        defer {
            controller.loginItemService = originalLoginItem
            reset(controller)
        }
        controller.loginItemService = loginItem
        controller.show(pane: .shortcuts)
        drainMainRunLoop(for: 0.3)

        loginItem.resetStatusReadCount()
        controller.selectedSettingsPane = .notifications
        drainMainRunLoop(for: 0.3)
        controller.selectedSettingsPane = .appearance
        drainMainRunLoop(for: 0.3)
        #expect(loginItem.statusReadCount == 0)

        // One read for the pane, however often its views read the value.
        controller.selectedSettingsPane = .general
        drainMainRunLoop(for: 0.3)
        for _ in 0..<5 {
            _ = controller.launchAtLogin
            _ = controller.launchAtLoginNeedsApproval
        }
        #expect(loginItem.statusReadCount == 1)
    }

    @Test func aWindowThatOpensOnGeneralReadsTheLoginItemOnce() {
        let controller = SettingsController.shared
        let originalLoginItem = controller.loginItemService
        let loginItem = FakeLoginItemService(status: .notRegistered)
        reset(controller)
        defer {
            controller.loginItemService = originalLoginItem
            reset(controller)
        }
        controller.loginItemService = loginItem
        controller.selectedSettingsPane = .general
        // Turned on in System Settings while the window was closed.
        loginItem.status = .enabled
        loginItem.resetStatusReadCount()

        controller.show(pane: nil)
        drainMainRunLoop(for: 0.3)

        #expect(controller.launchAtLogin)
        #expect(loginItem.statusReadCount == 1)
    }

    /// The system can refuse a change. The toggle already moved, so its readers
    /// are told to read the unchanged value again.
    @Test func aRefusedLoginItemChangeTellsTheToggleToGoBack() {
        let controller = SettingsController.shared
        let originalLoginItem = controller.loginItemService
        let loginItem = FakeLoginItemService(status: .notRegistered)
        loginItem.registerError = CocoaError(.featureUnsupported)
        defer { controller.loginItemService = originalLoginItem }
        controller.loginItemService = loginItem

        let toggle = SettingsObservationProbe { _ = controller.launchAtLogin }
        controller.launchAtLogin = true

        #expect(toggle.wasTold)
        #expect(!controller.launchAtLogin)
    }

    /// Each message names the switch as its label does.
    @Test func theLoginItemMessagesNameTheSwitch() {
        let controller = SettingsController.shared
        let originalLoginItem = controller.loginItemService
        let loginItem = FakeLoginItemService(status: .notRegistered)
        defer {
            controller.loginItemService = originalLoginItem
            controller.dismissStatus()
        }
        controller.loginItemService = loginItem

        let refusal = CocoaError(.featureUnsupported)
        loginItem.registerError = refusal
        controller.launchAtLogin = true
        #expect(controller.statusMessage == "Open YEN at Login failed: \(refusal.localizedDescription)")

        loginItem.registerError = nil
        loginItem.statusAfterRegister = .requiresApproval
        controller.launchAtLogin = true
        #expect(controller.statusMessage == "Open YEN at Login needs approval in System Settings")

        loginItem.statusAfterUnregister = .enabled
        controller.launchAtLogin = false
        #expect(controller.statusMessage == "Open YEN at Login is still active in System Settings")
    }

    @Test func keepSessionsRunningTellsItsReadersWhenThePreferenceChanges() {
        let controller = SettingsController.shared
        let defaults = UserDefaults.standard
        let original = defaults.object(forKey: PersistentSessions.enabledDefaultsKey)
        defer {
            if let original {
                defaults.set(original, forKey: PersistentSessions.enabledDefaultsKey)
            } else {
                defaults.removeObject(forKey: PersistentSessions.enabledDefaultsKey)
            }
        }

        let row = SettingsObservationProbe { _ = controller.persistentSessionsEnabled }
        // Off, so the test host never starts a session.
        controller.persistentSessionsEnabled = false

        #expect(row.wasTold)
        #expect(!controller.persistentSessionsEnabled)
        #expect(defaults.object(forKey: PersistentSessions.enabledDefaultsKey) as? Bool == false)
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private func reset(_ controller: SettingsController) {
        SettingsWindowController._testSetCloseMemoryModeOverride(nil)
        controller.hide()
        drainMainRunLoop()
        controller._testResetWindowState()
        controller.selectedSettingsPane = .general
        controller.resetKeybindReloadStateForTesting()
    }

    private func makeTestImage(named name: String, in root: URL) throws -> URL {
        let url = root.appendingPathComponent(name, isDirectory: false)
        let image = NSImage(size: NSSize(width: 12, height: 12))
        image.lockFocus()
        NSColor.systemOrange.setFill()
        NSBezierPath(rect: NSRect(x: 0, y: 0, width: 12, height: 12)).fill()
        image.unlockFocus()

        let tiffData = try #require(image.tiffRepresentation)
        let bitmap = try #require(NSBitmapImageRep(data: tiffData))
        let imageData = try #require(bitmap.representation(using: .png, properties: [:]))
        try imageData.write(to: url, options: .atomic)
        return url
    }
}
