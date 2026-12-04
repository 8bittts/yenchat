import Foundation
import Testing
@testable import YEN

@Suite(.serialized)
@MainActor
struct SettingsWorkspaceStateTests {
    private func watchWorkspaceRows(_ controller: SettingsController) -> SettingsObservationProbe {
        SettingsObservationProbe {
            _ = controller.tabSidebarEnabled
            _ = controller.tabSidebarPresentationMode
            _ = controller.paneStyle
            _ = controller.splitPaneLabelsEnabled
            _ = controller.splitPaneWorktreeNamingEnabled
            _ = controller.browserTerminalLinkCaptureEnabled
            _ = controller.browserSplitEnabled
            _ = controller.scratchpadEnabled
        }
    }

    @Test func workspaceRowsIgnoreAPaneSwitchAndFollowAWorkspaceChange() {
        let controller = SettingsController.shared
        reset(controller)
        defer { reset(controller) }
        controller.tabSidebarEnabled = true

        let rows = watchWorkspaceRows(controller)
        controller.selectedSettingsPane = .shortcuts
        drainMainRunLoop()
        #expect(!rows.wasTold)

        controller.tabSidebarEnabled = false
        #expect(rows.wasTold)
    }

    @Test func workspaceRowsFollowAPreferenceLoad() {
        let controller = SettingsController.shared
        reset(controller)
        defer { reset(controller) }

        let rows = watchWorkspaceRows(controller)
        let defaults = UserDefaults.standard
        defaults.set(false, forKey: TabSidebarPreferences.enabledPreferenceKey)
        defaults.set(
            TabSidebarPresentationMode.persistent.rawValue,
            forKey: TabSidebarPreferences.presentationModePreferenceKey
        )
        defaults.set(PaneStyle.compact.rawValue, forKey: PaneStyle.preferenceKey)
        defaults.set(true, forKey: SplitPaneLabelsPreferences.enabledPreferenceKey)
        defaults.set(true, forKey: SplitPaneLabelsPreferences.worktreeNamingEnabledPreferenceKey)
        defaults.set(true, forKey: NativeBrowserPreferences.terminalLinkCaptureEnabledPreferenceKey)
        defaults.set(true, forKey: NativeBrowserPreferences.browserSplitEnabledPreferenceKey)
        defaults.set(false, forKey: ScratchpadController.scratchpadEnabledPreferenceKey)

        controller.loadWorkspacePreferences()
        drainMainRunLoop()

        #expect(rows.wasTold)
        #expect(!controller.tabSidebarEnabled)
        #expect(controller.tabSidebarPresentationMode == .persistent)
        #expect(controller.paneStyle == .compact)
        #expect(controller.splitPaneLabelsEnabled)
        #expect(controller.splitPaneWorktreeNamingEnabled)
        #expect(controller.browserTerminalLinkCaptureEnabled)
        #expect(controller.browserSplitEnabled)
        #expect(!controller.scratchpadEnabled)
    }

    @Test func aPaneStyleChangeReachesThePaneLabelsAndIsStored() {
        let controller = SettingsController.shared
        reset(controller)
        defer { reset(controller) }
        controller.splitPaneLabelsEnabled = false
        let presentation = SplitPaneLabelSettings(settingsController: controller)

        controller.paneStyle = .compact
        drainMainRunLoop()

        #expect(presentation.paneStyle == .compact)
        #expect(PaneStyle.stored() == .compact)
        #expect(!presentation.isEnabled)
    }

    private func reset(_ controller: SettingsController) {
        SettingsWindowController._testSetCloseMemoryModeOverride(nil)
        controller.hide()
        drainMainRunLoop()
        controller._testResetWindowState()
        controller.selectedSettingsPane = .general
        controller.resetKeybindReloadStateForTesting()
        controller.paneStyle = .comfortable
        controller.tabSidebarEnabled = TabSidebarPreferences.defaultEnabled
        controller.tabSidebarPresentationMode = TabSidebarPreferences.defaultPresentationMode
        controller.splitPaneLabelsEnabled = SplitPaneLabelsPreferences.defaultEnabled
        controller.splitPaneWorktreeNamingEnabled = SplitPaneLabelsPreferences.defaultWorktreeNamingEnabled
        controller.browserTerminalLinkCaptureEnabled = NativeBrowserPreferences.defaultTerminalLinkCaptureEnabled
        controller.browserSplitEnabled = NativeBrowserPreferences.defaultBrowserSplitEnabled
        controller.scratchpadEnabled = true
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }
}
