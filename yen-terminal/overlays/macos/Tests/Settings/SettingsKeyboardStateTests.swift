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
        // The refresh after the window opens writes the same state.
        let deadline = Date().addingTimeInterval(10)
        while controller._testHasShowRefreshTask, Date() < deadline { drainMainRunLoop() }
        #expect(!controller._testHasShowRefreshTask)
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
            KeybindConflict(source: .macOS, description: "Original conflict")
        ]
        controller.keybindEntries = [entry]

        // The same action with new conflict details and a reserved lock.
        let rows = SettingsObservationProbe { _ = controller.keybindEntries }
        entry.conflicts = [
            KeybindConflict(source: .app, description: "Terminal conflict")
        ]
        entry.isReservedFixed = true
        controller.keybindEntries = [entry]

        #expect(rows.wasTold)
        let catalog = SettingsShortcutsCatalog.build(from: controller.keybindEntries)
        #expect(catalog.conflictCount == 1)
        #expect(catalog.entriesByGroup[.splits]?.first?.conflicts.first?.description == "Terminal conflict")
        #expect(catalog.entriesByGroup[.splits]?.first?.isReservedFixed == true)
    }

    /// `keybind = super+t=unbind` leaves New Tab without keys, until a later line binds them again.
    @Test(arguments: [
        ("keybind = super+t=unbind", false),
        ("keybind = super+t=unbind\nkeybind = super+t=new_tab", true),
        ("keybind = super+t=new_tab\nkeybind = super+t=unbind", false),
        ("keybind = super+t=unbind\nkeybind = super+y=new_tab", true),
        ("keybind = super+t=unbind\nkeybind = super+t=new_window", false),
    ])
    func aShortcutTheUserRemovedShowsNoKeys(config: String, hasKeys: Bool) throws {
        let settings = try SettingsSandbox(config: config + "\n")
        defer { settings.end() }
        settings.controller.keybinds.load()
        let entry = try #require(settings.controller.keybindEntries.first { $0.action == "new_tab" })
        #expect(entry.hasKeys == hasKeys)
    }

    @Test func aRemovedShortcutWorksAgainWhenItsKeysAreRecorded() throws {
        let settings = try SettingsSandbox(config: "keybind = super+t=unbind\n")
        defer { settings.end() }
        let controller = settings.controller
        controller.keybinds.load()
        let entry = try #require(controller.keybindEntries.first { $0.action == "new_tab" })
        var other = try #require(controller.keybindEntries.first { $0.action == "new_window" })
        other.currentTrigger = entry.defaultTrigger
        #expect(SettingsKeybindStore.duplicateEntry(of: other, in: controller.keybindEntries) == nil, "the keys are free")

        controller.updateKeybind(stableId: entry.stableId, trigger: entry.defaultTrigger)
        controller.flushPendingRealTimeConfigSyncForApplicationTermination()

        let lines = try settings.config.split(separator: "\n").filter { $0.hasPrefix("keybind") }
        #expect(lines == ["keybind = super+t=unbind", "keybind = super+t=new_tab"])
        controller.keybinds.load()
        #expect(controller.keybindEntries.first { $0.action == "new_tab" }?.hasKeys == true)
    }

    @Test func shortcutRowsShowRecordedAndResetShortcutsAtOnceAndWarnOnDuplicates() throws {
        let controller = SettingsController.shared
        let originalKeybindEntries = controller.keybindEntries
        try withSettingsConfigFile { _ in
            defer {
                controller.keybindEntries = originalKeybindEntries
                reset(controller)
            }

            reset(controller)
            controller.keybindEntries = KeybindRegistry.defaults
            let editable = controller.keybindEntries.filter { $0.isEditable }
            let copy = try #require(editable.first { $0.action == "copy_to_clipboard" })
            let paste = try #require(editable.first { $0.action == "paste_from_clipboard" })

            // The rows the pane draws: the catalog built from the controller's list.
            @MainActor func rows() -> SettingsShortcutsCatalog {
                SettingsShortcutsCatalog.build(from: controller.keybindEntries)
            }
            @MainActor func shownTrigger(_ stableId: String) -> String? {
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
    }

    @Test func recorderAccessibilityLabelsNameTheShortcut() {
        #expect(
            KeyRecorderButton.accessibilityLabel("Record shortcut", actionName: "Copy")
                == "Record shortcut for Copy"
        )
        #expect(KeyRecorderButton.accessibilityLabel("Record shortcut", actionName: "") == "Record shortcut")
    }

    private func reset(_ controller: SettingsController) {
        controller.hide()
        drainMainRunLoop()
        controller._testResetWindowState()
        controller.selectedSettingsPane = .general
        controller.keyboardRecordingActive = false
        controller.resetKeybindReloadStateForTesting()
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
}
