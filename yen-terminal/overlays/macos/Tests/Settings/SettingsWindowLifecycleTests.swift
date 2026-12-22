import AppKit
import Testing
@testable import YEN

@MainActor
struct SettingsWindowLifecycleTests {
    @Test func aReopenedWindowIsNewAndKeepsItsPaneAndFrame() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        controller.show(pane: .dictation)
        let closed = try #require(controller.window)
        #expect(closed.isVisible)
        let frame = NSRect(x: 64, y: 72, width: 1040, height: 700)
        closed.setFrame(frame, display: false)

        controller.toggleVisibility()
        drainMainRunLoop()
        #expect(!closed.isVisible)
        #expect(!controller._testHasWindow)
        #expect(closed.contentView == nil)
        #expect(closed.delegate == nil)
        #expect(controller._testStoredWindowFrame == frame)

        controller.toggleVisibility()
        let reopened = try #require(controller.window)
        #expect(reopened !== closed)
        #expect(reopened.isVisible)
        #expect(reopened.frame == frame)
        #expect(controller.selectedSettingsPane == .dictation)
    }

    /// Escape reaches the window as `cancelOperation`, which sends `cancel:` to
    /// the window's delegate. The window controller must answer it.
    @Test func escapeClosesTheWindowAndReleasesItsViews() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        controller.show()
        let window = try #require(controller.window)
        #expect(window.isVisible)

        window.cancelOperation(nil)
        drainMainRunLoop()

        #expect(!window.isVisible)
        #expect(!controller._testHasWindow)
        #expect(window.contentView == nil)
    }

    @Test func showRecreatesWindowWhenReusableInstanceLostContentView() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        controller.show(pane: .general)
        let originalWindow = try #require(controller.window)
        let expectedFrame = NSRect(x: 88, y: 96, width: 1020, height: 680)
        originalWindow.setFrame(expectedFrame, display: false)
        originalWindow.contentView = nil

        controller.show(pane: .notifications)
        drainMainRunLoop()

        let recreatedWindow = try #require(controller.window)
        #expect(recreatedWindow !== originalWindow)
        #expect(recreatedWindow.contentView != nil)
        #expect(recreatedWindow.frame == expectedFrame)
        #expect(recreatedWindow.isVisible)
        #expect(controller.selectedSettingsPane == .notifications)
    }

    @Test func aWindowSessionRefreshesOnceWhateverPanesItShows() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        controller.show(pane: .notifications)
        controller.show(pane: .general)
        #expect(controller._testHasShowRefreshTask)
        settings.waitForRefresh()
        #expect(!controller._testHasShowRefreshTask)

        controller.show(pane: .shortcuts)
        #expect(controller.selectedSettingsPane == .shortcuts)
        #expect(controller._testHasDeferredKeybindReloadTask)
        #expect(!controller._testHasShowRefreshTask)
        #expect(controller._testShowRefreshScheduleCount == 1)

        controller.hide()
        controller.show(pane: .dictation)
        #expect(controller._testHasShowRefreshTask)
        #expect(controller._testShowRefreshScheduleCount == 2)
    }

    @Test func aNewWindowHasTheStudioChromeAndTakesNoToolbar() {
        let window = SettingsWindowFactory.makeWindow(contentView: NSView(), lastFrame: nil, visibleFrame: nil)

        #expect(window.title == "YEN Settings")
        #expect(window.minSize == NSSize(
            width: SettingsSpacing.panelMinWidth, height: SettingsWindowFactory.minimumContentHeight
        ))
        #expect(!window.isReleasedWhenClosed)
        // The HIG dims a settings window's minimize and zoom buttons.
        #expect(window.styleMask == [.titled, .closable, .resizable, .fullSizeContentView])
        #expect(window.standardWindowButton(.zoomButton)?.isEnabled == false)
        // The preview fills the window under a transparent titlebar, and the
        // window is clear so the preview's opacity shows what is behind it.
        #expect(window.titleVisibility == .hidden)
        #expect(window.titlebarAppearsTransparent)
        #expect(!window.isOpaque)
        #expect(window.backgroundColor == .clear)
        #expect(window.hasShadow)

        // SwiftUI can attach a toolbar, which adds a strip above the preview.
        let layoutRect = window.contentLayoutRect
        window.toolbar = NSToolbar(identifier: "test.injection")
        #expect(window.toolbar == nil)
        #expect(window.contentLayoutRect == layoutRect)
    }

    @Test func windowTitleFollowsTheVisiblePane() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        // The title is hidden in the window, and it is still what Mission
        // Control, the Window menu and VoiceOver read.
        controller.show(pane: .notifications)
        #expect(controller.window?.title == "Notifications")

        controller.selectedSettingsPane = .shortcuts
        #expect(controller.window?.title == "Shortcuts")
    }

    // MARK: - Pending Edits

    @Test func aDeepLinkSavesPendingEditsBeforeItChangesThePane() throws {
        let settings = try SettingsSandbox(config: "theme = Baseline\ncopy-on-select = false\n")
        defer { settings.end() }
        let controller = settings.controller
        controller.show(pane: .appearance)
        settings.waitForRefresh()

        controller.copyOnSelect = true
        controller.applyTheme(ThemeInfo(name: "Final Theme", path: "/tmp/final.yen"))
        #expect(try settings.config == "theme = Baseline\ncopy-on-select = false\n")

        let deepLink = try #require(
            TerminalCommandPaletteView.settingsDeepLinkDefinitions.first { $0.pane == .shortcuts }
        )
        TerminalCommandPaletteView.openSettingsDeepLink(deepLink)

        #expect(controller.selectedSettingsPane == .shortcuts)
        try expectBothEditsSaved(settings)
    }

    @Test func quittingSavesPendingEdits() throws {
        let settings = try SettingsSandbox(config: "theme = Baseline\ncopy-on-select = false\n")
        defer { settings.end() }
        let controller = settings.controller
        controller.show(pane: .appearance)
        settings.waitForRefresh()

        controller.applyTheme(ThemeInfo(name: "Final Theme", path: "/tmp/final.yen"))
        controller.flushPendingRealTimeConfigSyncForApplicationTermination()
        #expect(try settings.config.contains("theme = Final Theme"))

        controller.copyOnSelect = true
        controller.flushPendingRealTimeConfigSyncForApplicationTermination()
        try expectBothEditsSaved(settings)
    }

    private func expectBothEditsSaved(_ settings: SettingsSandbox) throws {
        #expect(!settings.controller._testHasPendingRealTimeConfigSync)
        #expect(!settings.controller._testHasPendingThemeSelectionCommit)
        let saved = try settings.config
        #expect(saved.contains("theme = Final Theme"))
        #expect(saved.contains("copy-on-select = both"))
    }

    /// The debounced write reads the controller's values when it fires. An
    /// external reload inside that window re-read them from disk, so the write
    /// stored the old value and the edit was lost.
    @Test func externalConfigReloadKeepsAPendingRealTimeEdit() throws {
        let settings = try SettingsSandbox(config: "copy-on-select = false\n")
        defer { settings.end() }
        let controller = settings.controller
        controller.show(pane: .general)
        settings.waitForRefresh()

        controller.copyOnSelect = true
        #expect(controller._testHasPendingRealTimeConfigSync)
        try settings.editOutside("copy-on-select = false\nmouse-hide-while-typing = true\n")

        #expect(controller.copyOnSelect)
        #expect(!controller._testHasPendingRealTimeConfigSync)
        let saved = try settings.config
        #expect(saved.contains("copy-on-select = both"))
        #expect(saved.contains("mouse-hide-while-typing = true"))
    }

    // MARK: - Panes

    @Test func openingEveryPaneChangesNoSetting() throws {
        let config = "# A note\ntheme = Baseline\ncopy-on-select = false\nfont-size = 15\n"
        let settings = try SettingsSandbox(config: config)
        defer { settings.end() }
        let controller = settings.controller
        let keys = Set(WindowBorderPreferences.table.keys + WorkspacePreferences.table.keys)
        func stored() -> NSDictionary {
            NSDictionary(dictionary: SettingsSandbox.storedPreferences.filter { keys.contains($0.key) })
        }
        let before = stored()

        for pane in SettingsPane.allCases {
            controller.show(pane: pane)
            settings.waitForRefresh()
            drainMainRunLoop()
            #expect(!controller._testHasPendingRealTimeConfigSync, "\(pane)")
        }
        controller.hide()

        #expect(try settings.config == config)
        #expect(stored() == before)
    }

    /// The Dictation pane reads its permissions on activation and after a
    /// request, so it starts no timer.
    @Test func permissionPollingRunsOnlyForTheNotificationsPane() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.show()
        settings.waitForRefresh()

        for pane in SettingsPane.allCases {
            controller.selectedSettingsPane = .notifications
            #expect(controller._testPermissionPollingActive)
            controller.selectedSettingsPane = pane
            drainMainRunLoop()
            #expect(controller._testPermissionPollingActive == (pane == .notifications), "\(pane)")
        }
    }

    /// The translation languages belong to the Dictation pane. Reading them can
    /// start a download and report on it, which no other pane should do.
    @Test func onlyTheDictationPaneReadsTheTranslationLanguages() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        for pane in SettingsPane.allCases where pane != .dictation {
            controller.show(pane: pane)
            settings.waitForRefresh()
            #expect(!controller._testReadsTranslationLanguages, "\(pane)")
        }

        controller.show(pane: .dictation)
        #expect(controller._testReadsTranslationLanguages)
        controller.hide()
        drainMainRunLoop()
        #expect(!controller._testReadsTranslationLanguages)
    }

    /// The microphone list is read each time the pane that shows it opens, and it
    /// is there before the pane first draws.
    @Test func theMicrophoneListIsReadWhenTheDictationPaneOpens() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        let unplugged = "unit-test-microphone"
        func isListed() -> Bool {
            controller.dictationInputDeviceOptions.contains { $0.identifier == unplugged }
        }

        controller.show(pane: .general)
        settings.waitForRefresh()
        DictationAudioDeviceStore.setSelectedUID(unplugged)
        controller.show(pane: .dictation)
        #expect(isListed())

        controller.show(pane: .general)
        DictationAudioDeviceStore.setSelectedUID(nil)
        controller.show(pane: .dictation)
        #expect(!isListed())
        #expect(!controller.dictationInputDeviceOptions.isEmpty)
    }

    @Test func closingTheWindowEndsTheWorkOfEveryPane() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        for pane in SettingsPane.allCases {
            for refreshes in [true, false] {
                controller.show(pane: pane)
                if refreshes { settings.waitForRefresh() }
                controller.hide()

                #expect(!controller._testHasShowRefreshTask, "\(pane)")
                #expect(!controller._testHasDeferredThemeLoadTask, "\(pane)")
                #expect(!controller._testHasDeferredFontLoadTask, "\(pane)")
                #expect(!controller._testHasDeferredKeybindReloadTask, "\(pane)")
                #expect(!controller._testPermissionPollingActive, "\(pane)")
            }
        }
    }

    @Test func soundPreviewPendingIsCancelledOnWindowClose() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.show(pane: .notifications)
        settings.waitForRefresh()

        controller.previewSound("Basso")
        #expect(controller._testHasPendingNotificationPreview)

        controller.hide()
        #expect(!controller._testHasPendingNotificationPreview)
    }

    // MARK: - Status

    @Test func errorStatusStaysUntilDismissedAndEveryStatusIsAnnounced() {
        let controller = SettingsController.shared
        var announcements: [String] = []
        controller.testStatusAnnouncementHandler = { announcements.append($0) }
        defer {
            controller.testStatusAnnouncementHandler = nil
            controller._testResetStatusState()
        }

        controller._testShowStatus("Apply failed: disk full", severity: .error, duration: 0.01)

        #expect(controller.statusMessage == "Apply failed: disk full")
        #expect(!controller._testStatusClearsItself)
        #expect(announcements == ["Apply failed: disk full"])

        controller._testShowStatus("Imported background image", severity: .success, duration: 5)
        #expect(controller._testStatusClearsItself)
        #expect(announcements == ["Apply failed: disk full", "Imported background image"])

        controller.dismissStatus()
        #expect(controller.statusMessage.isEmpty)
        #expect(!controller._testStatusClearsItself)
    }

    @Test func statusNoticeTimerResetsWhenSameMessageIsShownAgain() async throws {
        let controller = SettingsController.shared
        controller._testResetStatusState()
        defer { controller._testResetStatusState() }

        controller._testShowStatus("Add Command", severity: .warning, duration: 60)
        controller._testShowStatus("Add Command", severity: .warning, duration: 0.35)
        #expect(controller.statusMessage == "Add Command")
        #expect(controller.statusSeverity == .warning)

        // The second call set the time, so the message goes long before the first minute ends.
        try await waitUntil { !controller._testStatusClearsItself }
        #expect(controller.statusMessage.isEmpty)
    }

    // MARK: - Shortcut List

    private let commandEqual = KeyTrigger(modifiers: KeyModifiers(cmd: true), key: "equal")

    private func equalizeEntry(_ settings: SettingsSandbox) -> KeybindEntry? {
        settings.controller.keybindEntries.first { $0.action == "equalize_splits" }
    }

    /// A Settings window on the Shortcuts pane, with its list read from an empty config.
    private func openShortcutsPane() async throws -> SettingsSandbox {
        let settings = try SettingsSandbox()
        settings.controller.show(pane: .shortcuts)
        settings.waitForRefresh()
        try await waitUntil {
            !settings.controller._testHasDeferredKeybindReloadTask && equalizeEntry(settings) != nil
        }
        #expect(equalizeEntry(settings)?.isUserOverride == false)
        return settings
    }

    @Test func aConfigChangeRefreshesTheShortcutListAfterTheRecordingEnds() async throws {
        let settings = try await openShortcutsPane()
        defer { settings.end() }
        let controller = settings.controller

        controller.keyboardRecordingActive = true
        try settings.editOutside("keybind = super+=equalize_splits\n")
        #expect(controller.keybindReloadPending)
        #expect(!controller._testHasDeferredKeybindReloadTask)
        #expect(controller.statusMessage == "Config changed; list refreshes after recording.")
        #expect(controller.statusSeverity == .info)

        controller.keyboardRecordingActive = false
        #expect(!controller.keybindReloadPending)
        try await waitUntil { equalizeEntry(settings)?.isUserOverride == true }
        #expect(equalizeEntry(settings)?.currentTrigger == commandEqual)
        #expect(equalizeEntry(settings)?.isUserOverride == true)
    }

    @Test func aConfigChangeRefreshesTheShortcutListOnlyWhileItsPaneShows() async throws {
        let settings = try await openShortcutsPane()
        defer { settings.end() }
        let controller = settings.controller

        controller.selectedSettingsPane = .general
        try settings.editOutside("keybind = super+=equalize_splits\n")
        #expect(controller.keybindReloadPending)
        #expect(!controller._testHasDeferredKeybindReloadTask)

        controller.selectedSettingsPane = .shortcuts
        #expect(!controller.keybindReloadPending)
        try await waitUntil { equalizeEntry(settings)?.isUserOverride == true }
        #expect(equalizeEntry(settings)?.currentTrigger == commandEqual)

        try settings.editOutside("")
        try await waitUntil { equalizeEntry(settings)?.isUserOverride == false }
        #expect(equalizeEntry(settings)?.isUserOverride == false)
    }

    @Test func reservedFixedShortcutRejectionShowsSharedWarningAndKeepsExistingBinding() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.keybindEntries = KeybindRegistry.defaults
        let paste = try #require(
            controller.keybindEntries.first { $0.action == "paste_from_clipboard" && $0.isEditable }
        )

        let reserved = KeyTrigger(modifiers: KeyModifiers(cmd: true, shift: true), key: "j")
        #expect(
            controller.updateKeybind(stableId: paste.stableId, trigger: reserved)
                == .rejected(.reservedFixedShortcut)
        )

        let kept = controller.keybindEntries.first { $0.stableId == paste.stableId }
        #expect(kept?.currentTrigger == paste.currentTrigger)
        #expect(controller.statusMessage == KeybindRegistry.reservedFixedShortcutValidationMessage)
        #expect(controller.statusSeverity == .warning)
    }

    @Test func resetKeybindIgnoresLockedEntries() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.keybindEntries = KeybindRegistry.defaults
        let locked = try #require(
            controller.keybindEntries.firstIndex { $0.action == "yen_show_settings" && !$0.isEditable }
        )
        let changed = KeyTrigger(modifiers: KeyModifiers(cmd: true), key: "y")
        controller.keybindEntries[locked].currentTrigger = changed
        controller.keybindEntries[locked].isUserOverride = true

        controller.resetKeybind(stableId: controller.keybindEntries[locked].stableId)

        #expect(controller.keybindEntries[locked].currentTrigger == changed)
        #expect(controller.keybindEntries[locked].isUserOverride)
    }
}

@MainActor
struct LaunchWindowLifecycleTests {
    @Test func initialTerminalWindowAutoShowIsSuppressedUnderXCTest() async throws {
        // Assert the DELTA, not a globally empty registry. Earlier suites in a
        // whole-target run leave windowless TerminalControllers in `.all` that no
        // amount of closing can deregister, so the old absolute assertion passed only
        // when this suite happened to run first. What this test actually claims is
        // narrower and order-independent: launching under XCTest must not ADD a
        // terminal window.
        await closeAllTerminalWindows()
        defer { TerminalController.all.forEach { $0.window?.close() } }

        let appDelegate = try #require(NSApp.delegate as? AppDelegate)
        #expect(isRunningUnderXCTest())
        let before = TerminalController.all.count

        appDelegate.launchInitialTerminalWindowIfNeeded()
        drainMainRunLoop()

        #expect(TerminalController.all.count == before)
        await closeAllTerminalWindows()
    }

    private func closeAllTerminalWindows() async {
        TerminalController.all.forEach { $0.window?.close() }
        // Controllers deregister from `TerminalController.all` on an async hop, so a
        // fixed `RunLoop.main.run` drain both blocked the main actor and gave up too
        // early -- leaving live controllers behind for whichever suite ran next.
        var spins = 0
        while !TerminalController.all.isEmpty, spins < 200 {
            try? await Task.sleep(nanoseconds: 10_000_000)
            spins += 1
        }
    }
}
