import Foundation
import Testing
@testable import YEN

@Suite(.serialized)
@MainActor
struct SettingsWorkspaceStateTests {
    private func watchWorkspaceRows(_ controller: SettingsController) -> SettingsObservationProbe {
        SettingsObservationProbe { _ = controller.captureWorkspacePreferenceState() }
    }

    @Test func workspaceRowsIgnoreAPaneSwitchAndFollowAWorkspaceChange() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller

        let rows = watchWorkspaceRows(controller)
        controller.selectedSettingsPane = .shortcuts
        drainMainRunLoop()
        #expect(!rows.wasTold)

        controller.tabSidebarEnabled = false
        #expect(rows.wasTold)
    }

    @Test func workspaceRowsFollowAPreferenceLoad() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        let stored = WorkspacePreferenceState(
            tabSidebarEnabled: false,
            tabSidebarPresentationMode: .persistent,
            tabSidebarPersistentVisible: false,
            paneStyle: .compact,
            splitPaneLabelsEnabled: false,
            splitPaneWorktreeNamingEnabled: true,
            scratchpadEnabled: false,
            backgroundImageScope: .wholeWindow
        )

        let rows = watchWorkspaceRows(controller)
        WorkspacePreferences.store(stored)
        controller.loadWorkspacePreferences()

        #expect(rows.wasTold)
        #expect(controller.captureWorkspacePreferenceState() == stored)
    }

    @Test func aPaneStyleChangeReachesThePaneLabelsAndIsStored() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        controller.splitPaneLabelsEnabled = false
        let presentation = SplitPaneLabelSettings(settingsController: controller)

        controller.paneStyle = .compact
        drainMainRunLoop()

        #expect(presentation.paneStyle == .compact)
        #expect(PaneStyle.stored() == .compact)
        #expect(!presentation.isEnabled)
    }
}
