import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsKeyboardStateTests {
    @Test func aSameValueRecorderAssignmentClearsThePendingReload() {
        let controller = SettingsController.shared
        let originalKeybindEntries = controller.keybindEntries
        defer {
            controller.keybindEntries = originalKeybindEntries
            reset(controller)
        }

        reset(controller)
        controller.show(pane: .shortcuts)
        waitForSettingsBootstrapToFinish(controller)
        controller.resetKeybindReloadStateForTesting()
        controller.selectedSettingsPane = .general
        controller.keybindEntries = KeybindRegistry.defaults
        #expect(!controller.keybindReloadPending)
        #expect(!controller.keyboardRecordingActive)

        let notice = SettingsObservationProbe { _ = controller.keybindReloadPending }
        #expect(!controller.consumeConfigReloadForKeybinds(isSettingsVisible: true))
        #expect(notice.wasTold)
        #expect(controller.keybindReloadPending)

        // The pane writes the recorder state when it appears, changed or not.
        controller.selectedSettingsPane = .shortcuts
        controller.keyboardRecordingActive = false

        #expect(!controller.keybindReloadPending)
        #expect(!controller.keyboardRecordingActive)
    }

    @Test func shortcutRowsAreToldWhenAnEntryChangesInPlace() {
        let controller = SettingsController.shared
        let originalKeybindEntries = controller.keybindEntries
        defer {
            controller.keybindEntries = originalKeybindEntries
            reset(controller)
        }

        reset(controller)
        var entry = KeybindEntry(
            action: "split:left",
            displayName: "Split Left",
            category: .splits,
            trigger: KeyTrigger(modifiers: KeyModifiers(cmd: true), key: "d", keyCode: 2, displayKey: "D")
        )
        entry.conflicts = [
            KeybindConflict(source: .macOS(name: "Mission Control"), description: "Original conflict")
        ]
        controller.keybindEntries = [entry]

        // The same action with new conflict details and a reserved lock.
        let rows = SettingsObservationProbe { _ = controller.keybindEntries }
        entry.conflicts = [
            KeybindConflict(
                source: .app(bundleId: "com.apple.Terminal", name: "Terminal", icon: nil),
                description: "Terminal conflict"
            )
        ]
        entry.isReservedFixed = true
        controller.keybindEntries = [entry]

        #expect(rows.wasTold)
        let catalog = SettingsShortcutsCatalog.build(from: controller.keybindEntries)
        #expect(catalog.conflictCount == 1)
        #expect(catalog.entriesByGroup[.splits]?.first?.conflicts.first?.description == "Terminal conflict")
        #expect(catalog.entriesByGroup[.splits]?.first?.isReservedFixed == true)
    }

    @Test func shortcutRowsShowRecordedAndResetShortcutsAtOnceAndWarnOnDuplicates() throws {
        let controller = SettingsController.shared
        let originalKeybindEntries = controller.keybindEntries
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("yen-keyboard-derived-rows-\(UUID().uuidString)", isDirectory: true)
        let configURL = tempRoot.appendingPathComponent("config.yen", isDirectory: false)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        try "".write(to: configURL, atomically: true, encoding: .utf8)
        SettingsController._testSetConfigPathOverride(configURL.path)
        defer {
            controller.keybindEntries = originalKeybindEntries
            controller._testResetStatusState()
            SettingsController._testSetConfigPathOverride(nil)
            try? FileManager.default.removeItem(at: tempRoot)
            reset(controller)
        }

        reset(controller)
        controller.keybindEntries = KeybindRegistry.defaults
        let editable = controller.keybindEntries.filter { $0.isEditable }
        let copy = try #require(editable.first { $0.action == "copy_to_clipboard" })
        let paste = try #require(editable.first { $0.action == "paste_from_clipboard" })

        // The rows the pane draws: the catalog built from the controller's list.
        func rows() -> SettingsShortcutsCatalog {
            SettingsShortcutsCatalog.build(from: controller.keybindEntries)
        }
        func shownTrigger(_ stableId: String) -> String? {
            rows().entries.first(where: { $0.stableId == stableId })?.currentTrigger.displayString
        }
        #expect(rows().entries.count == KeybindRegistry.defaults.count)
        #expect(shownTrigger(copy.stableId) == copy.defaultTrigger.displayString)

        let recorded = SettingsObservationProbe { _ = controller.keybindEntries }
        let result = controller.updateKeybind(stableId: copy.stableId, trigger: paste.currentTrigger)

        #expect(result == .recorded)
        #expect(recorded.wasTold)
        #expect(shownTrigger(copy.stableId) == paste.currentTrigger.displayString)
        #expect(rows().duplicateStableIDs.contains(copy.stableId))
        #expect(rows().duplicateStableIDs.contains(paste.stableId))
        #expect(
            controller.statusMessage
                == "\(paste.currentTrigger.displayString) is also assigned to \(paste.displayName)."
        )
        #expect(controller.statusSeverity == .warning)

        let restored = SettingsObservationProbe { _ = controller.keybindEntries }
        controller.resetKeybind(stableId: copy.stableId)

        #expect(restored.wasTold)
        #expect(shownTrigger(copy.stableId) == copy.defaultTrigger.displayString)
        #expect(!rows().duplicateStableIDs.contains(copy.stableId))
    }

    @Test func recorderAccessibilityLabelsNameTheShortcut() {
        #expect(
            KeyRecorderButton.accessibilityLabel("Record shortcut", actionName: "Copy")
                == "Record shortcut for Copy"
        )
        #expect(KeyRecorderButton.accessibilityLabel("Record shortcut", actionName: "") == "Record shortcut")
    }

    private func reset(_ controller: SettingsController) {
        SettingsWindowController._testSetCloseMemoryModeOverride(nil)
        controller.hide()
        drainMainRunLoop()
        controller._testResetWindowState()
        controller.selectedSettingsPane = .general
        controller.keyboardRecordingActive = false
        controller.resetKeybindReloadStateForTesting()
    }

    private func waitForSettingsBootstrapToFinish(
        _ controller: SettingsController,
        timeout: TimeInterval = 0.3
    ) {
        let deadline = Date().addingTimeInterval(timeout)
        while controller._testHasShowRefreshTask, Date() < deadline {
            drainMainRunLoop()
        }
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
}
