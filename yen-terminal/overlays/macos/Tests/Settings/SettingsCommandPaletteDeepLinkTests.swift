import Observation
import Testing
@testable import YEN

@MainActor
struct SettingsCommandPaletteDeepLinkTests {
    @Test func settingsDeepLinkCatalogRemainsStableAndComplete() {
        let deepLinks = TerminalCommandPaletteView.settingsDeepLinkDefinitions

        #expect(deepLinks.map(\.title) == [
            "Settings: Appearance",
            "Settings: General",
            "Settings: Notifications",
            "Settings: Dictation",
            "Settings: Shortcuts",
        ])
        #expect(deepLinks.map(\.pane) == [.appearance, .general, .notifications, .dictation, .shortcuts])
        #expect(Set(deepLinks.map(\.title)).count == deepLinks.count)
        #expect(Set(deepLinks.map(\.id)).count == deepLinks.count)
        // Every pane can be opened from the command palette.
        #expect(Set(deepLinks.map(\.pane)) == Set(SettingsPane.allCases))
    }

    @Test func paletteIsToldOnlyAboutTheSettingsItsActionsUse() {
        let controller = SettingsController.shared
        let originalScope = controller.windowBorderScope
        let originalRecording = controller.keyboardRecordingActive
        let originalMessage = controller.statusMessage
        defer {
            controller.windowBorderScope = originalScope
            controller.keyboardRecordingActive = originalRecording
            controller.statusMessage = originalMessage
        }

        final class Counter: @unchecked Sendable { var value = 0 }
        let changes = Counter()
        func watchPaletteInputs() {
            withObservationTracking {
                _ = TerminalCommandPaletteView.SettingsInputs(controller)
            } onChange: {
                changes.value += 1
            }
        }

        // Settings no palette action reads: a status message and the recorder state.
        watchPaletteInputs()
        controller.statusMessage = "Saved"
        controller.keyboardRecordingActive.toggle()
        #expect(changes.value == 0)

        // A setting the Window Border actions read.
        controller.windowBorderScope = originalScope == .window ? .focusedSplit : .window
        #expect(changes.value == 1)
    }

    @Test func settingsDeepLinkActionsRouteToExpectedTabs() {
        let controller = SettingsController.shared
        reset(controller)
        defer { reset(controller) }

        for deepLink in TerminalCommandPaletteView.settingsDeepLinkDefinitions {
            // Start on a different pane so the route is what selects the target.
            controller.selectedSettingsPane = deepLink.pane == .appearance ? .shortcuts : .appearance
            TerminalCommandPaletteView.openSettingsDeepLink(deepLink)
            #expect(controller.selectedSettingsPane == deepLink.pane)
        }
    }

    @Test func scratchpadCommandVisibilityFollowsWorkspaceToggleState() {
        #expect(TerminalCommandPaletteView.shouldShowScratchpadCommand(scratchpadEnabled: true))
        #expect(!TerminalCommandPaletteView.shouldShowScratchpadCommand(scratchpadEnabled: false))
    }

    @Test func tabSidebarCommandVisibilityFollowsWorkspaceToggleState() {
        #expect(TerminalCommandPaletteView.shouldShowTabSidebarCommand(tabSidebarEnabled: true))
        #expect(!TerminalCommandPaletteView.shouldShowTabSidebarCommand(tabSidebarEnabled: false))
    }

    @Test func splitLabelCommandVisibilityRequiresEnabledSettingAndSplitContext() {
        #expect(
            TerminalCommandPaletteView.shouldShowSplitLabelCommand(
                splitPaneLabelsEnabled: true,
                hasMultiplePanes: true
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldShowSplitLabelCommand(
                splitPaneLabelsEnabled: false,
                hasMultiplePanes: true
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldShowSplitLabelCommand(
                splitPaneLabelsEnabled: true,
                hasMultiplePanes: false
            )
        )
    }

    @Test func surfaceRefocusSuppressionTargetsPanelLaunchingPaletteActions() {
        #expect(
            TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "workspace:rename-split-label"
            )
        )
        #expect(
            TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "workspace:toggle-scratchpad"
            )
        )
        #expect(
            TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "search:action:workspace:toggle-scratchpad"
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "settings:open"
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(
                for: "search:file:verify-guide.md"
            )
        )
    }

    @Test func notificationSettingsRouteTargetsTheNotificationsPane() {
        let controller = SettingsController.shared
        reset(controller)
        defer { reset(controller) }

        controller.selectedSettingsPane = .general
        controller.showNotificationSettings()
        #expect(controller.selectedSettingsPane == .notifications)
    }

    @Test func windowBorderCommandPaletteActionsRemainStable() {
        let actions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: false,
            scope: .window,
            colorMode: .manual,
            focusedPalette: .aurora,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: false,
            resolvedThemeName: nil,
            reduceMotion: false,
            differentiateWithoutColor: false
        )

        #expect(actions.map(\.id) == [
            "window-border:toggle",
            "window-border:match-theme",
            "window-border:scope",
            "window-border:cycle-focused",
            "window-border:cycle-unfocused",
            "window-border:accessibility-display",
        ])
        #expect(actions.map(\.title) == [
            "Window Border: Toggle",
            "Window Border: Toggle Match Theme",
            "Window Border: Toggle Focused Pane",
            "Window Border: Cycle Focused Palette",
            "Window Border: Cycle Unfocused Palette",
            "Window Border: Open Accessibility Display Settings",
        ])
    }

    @Test func windowBorderCommandPaletteDescriptionsTrackThemeAndAccessibilityState() {
        let manualActions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: true,
            scope: .window,
            colorMode: .manual,
            focusedPalette: .ocean,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: false,
            resolvedThemeName: nil,
            reduceMotion: true,
            differentiateWithoutColor: true
        )
        let manualLookup = Dictionary(uniqueKeysWithValues: manualActions.map { ($0.id, $0) })

        #expect(
            manualLookup["window-border:scope"]?.description
                == "Outline the focused pane instead of the whole window"
        )
        let splitActions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: true,
            scope: .focusedSplit,
            colorMode: .manual,
            focusedPalette: .ocean,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: false,
            resolvedThemeName: nil,
            reduceMotion: false,
            differentiateWithoutColor: false
        )
        #expect(
            splitActions.first { $0.id == "window-border:scope" }?.description
                == "Outline the whole window instead of the focused pane"
        )
        #expect(
            manualLookup["window-border:cycle-focused"]?.description
                == "Focused palette: Ocean"
        )
        #expect(
            manualLookup["window-border:cycle-unfocused"]?.description
                == "Unfocused palette: Graphite"
        )
        #expect(
            manualLookup["window-border:accessibility-display"]?.description
                == "Reduce Motion is on, so the border does not animate. Differentiate Without Color is on, so unfocused borders are dashed. Open macOS Accessibility > Display."
        )

        let themedActions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: true,
            scope: .window,
            colorMode: .matchTheme,
            focusedPalette: .ocean,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: true,
            resolvedThemeName: nil,
            reduceMotion: false,
            differentiateWithoutColor: false
        )
        let themedLookup = Dictionary(uniqueKeysWithValues: themedActions.map { ($0.id, $0) })

        #expect(
            themedLookup["window-border:match-theme"]?.description
                == "Match Theme is on, but the theme is unresolved; currently using manual fallback colors"
        )
        // Match Theme picks the colors, so the rows that cycle a palette leave the list.
        #expect(themedActions.map(\.id) == [
            "window-border:toggle",
            "window-border:match-theme",
            "window-border:scope",
            "window-border:accessibility-display",
        ])
        #expect(
            themedLookup["window-border:accessibility-display"]?.description
                == "Open macOS Accessibility > Display for Reduce Motion and Differentiate Without Color."
        )
    }

    @Test func windowBorderMatchThemeCommandUsesResolvedThemeNameWhenAvailable() {
        let actions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: true,
            scope: .window,
            colorMode: .matchTheme,
            focusedPalette: .aurora,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: false,
            resolvedThemeName: "Nebula Glow",
            reduceMotion: false,
            differentiateWithoutColor: false
        )
        let lookup = Dictionary(uniqueKeysWithValues: actions.map { ($0.id, $0) })

        #expect(
            lookup["window-border:match-theme"]?.description
                == "Using active theme (Nebula Glow); switch to manual focused/unfocused palettes"
        )
        #expect(
            lookup["window-border:accessibility-display"]?.searchTags
                == ["window", "border", "accessibility", "display", "reduce motion", "differentiate without color"]
        )
    }

    @Test func windowBorderCommandPaletteSearchTagsIncludeModeAndPaletteLabels() {
        let actions = TerminalCommandPaletteView.windowBorderActionSnapshotsForTesting(
            borderEnabled: true,
            scope: .window,
            colorMode: .manual,
            focusedPalette: .aurora,
            unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: false,
            resolvedThemeName: nil,
            reduceMotion: false,
            differentiateWithoutColor: false
        )
        let lookup = Dictionary(uniqueKeysWithValues: actions.map { ($0.id, $0.searchTags) })

        #expect(lookup["window-border:match-theme"]?.contains("manual") == true)
        #expect(lookup["window-border:match-theme"]?.contains("match theme") == true)
        #expect(lookup["window-border:cycle-focused"]?.contains("aurora") == true)
        #expect(lookup["window-border:cycle-unfocused"]?.contains("graphite") == true)
    }

    private func reset(_ controller: SettingsController) {
        controller.hide()
        controller.selectedSettingsPane = .general
    }
}
