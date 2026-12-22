import Foundation
import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct TabSidebarPreferencesTests {
    /// Every workspace setting with a value that is not its default.
    private let changed = WorkspacePreferenceState(
        tabSidebarEnabled: false,
        tabSidebarPresentationMode: .persistent,
        tabSidebarPersistentVisible: false,
        paneStyle: .compact,
        splitPaneLabelsEnabled: false,
        splitPaneWorktreeNamingEnabled: true,
        scratchpadEnabled: false,
        backgroundImageScope: .wholeWindow
    )

    @Test(arguments: [
        (true, .persistent, true, true),
        (true, .persistent, false, false),
        (false, .persistent, true, false),
        (true, .transient, true, false),
    ] as [(Bool, TabSidebarPresentationMode, Bool, Bool)])
    func aLaunchShowsTheRailOnlyWhenItIsOnDockedAndOpen(
        enabled: Bool, mode: TabSidebarPresentationMode, railOpen: Bool, shows: Bool
    ) throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }

        settings.loadSidebar(mode, enabled: enabled, railOpen: railOpen)

        #expect(TabSidebarController.shared.visible == shows)
        #expect(settings.controller.tabSidebarEnabled == enabled)
        #expect(settings.controller.tabSidebarPresentationMode == mode)
        #expect(TabSidebarController.persistentVisible == railOpen)
    }

    @Test func everyWorkspaceSettingIsStoredWhenItChanges() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        #expect(controller.captureWorkspacePreferenceState() == WorkspacePreferences.defaultState)

        controller.tabSidebarPresentationMode = .persistent
        TabSidebarController.shared.setPersistentVisiblePreference(false)
        controller.tabSidebarEnabled = false
        controller.paneStyle = .compact
        controller.splitPaneLabelsEnabled = false
        controller.splitPaneWorktreeNamingEnabled = true
        controller.scratchpadEnabled = false
        controller.backgroundImageScope = .wholeWindow

        #expect(controller.captureWorkspacePreferenceState() == changed)
        #expect(WorkspacePreferences.state() == changed)
    }

    /// Each announcement lays out the sidebar of every window again.
    @Test func aWholeWorkspaceStateIsAnnouncedOnce() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let controller = settings.controller
        var announced = 0
        let observer = NotificationCenter.default.addObserver(
            forName: .yenTabSidebarStateDidChange, object: nil, queue: nil
        ) { _ in announced += 1 }
        defer { NotificationCenter.default.removeObserver(observer) }

        // A reset or a rollback.
        controller.restoreWorkspacePreferenceState(changed)
        #expect(announced == 1)
        #expect(controller.captureWorkspacePreferenceState() == changed)
        #expect(WorkspacePreferences.state() == changed)

        // A launch or a config reload.
        WorkspacePreferences.store(WorkspacePreferences.defaultState)
        controller.loadWorkspacePreferences()
        #expect(announced == 2)
        #expect(controller.captureWorkspacePreferenceState() == WorkspacePreferences.defaultState)
    }

    @Test func turningTheSidebarOffKeepsAnOpenRailForLater() throws {
        let settings = try SettingsSandbox()
        defer { settings.end() }
        let sidebar = TabSidebarController.shared
        settings.controller.tabSidebarPresentationMode = .persistent
        #expect(sidebar.visible)

        settings.controller.tabSidebarEnabled = false
        #expect(!sidebar.visible)
        #expect(TabSidebarController.persistentVisible)

        settings.controller.tabSidebarEnabled = true
        #expect(sidebar.visible)
    }
}
