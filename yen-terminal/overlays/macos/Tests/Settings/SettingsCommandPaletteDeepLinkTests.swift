import Testing
@testable import YEN

@MainActor
@Suite(.serialized)
struct SettingsCommandPaletteDeepLinkTests {
    private let controller = SettingsController.shared

    @Test func everySettingsPaneHasARowThatOpensIt() {
        let rows = TerminalCommandPaletteView.settingsDeepLinkDefinitions
        #expect(rows.map(\.title) == [
            "Settings: Appearance", "Settings: General", "Settings: Notifications", "Settings: Dictation",
            "Settings: Shortcuts",
        ])
        #expect(Set(rows.map(\.pane)) == Set(SettingsPane.allCases))
        #expect(Set(rows.map(\.id)).count == rows.count)

        defer {
            controller.hide()
            controller.selectedSettingsPane = .general
        }
        for row in rows {
            // Another pane is open, so only the row can select this one.
            controller.selectedSettingsPane = row.pane == .appearance ? .shortcuts : .appearance
            TerminalCommandPaletteView.openSettingsDeepLink(row)
            #expect(controller.selectedSettingsPane == row.pane)
        }
        controller.selectedSettingsPane = .general
        controller.showNotificationSettings()
        #expect(controller.selectedSettingsPane == .notifications)
    }

    @Test func paletteIsToldOnlyAboutTheSettingsItsActionsUse() {
        let originalScope = controller.windowBorderScope
        let originalRecording = controller.keyboardRecordingActive
        let originalMessage = controller.statusMessage
        defer {
            controller.windowBorderScope = originalScope
            controller.keyboardRecordingActive = originalRecording
            controller.statusMessage = originalMessage
        }
        let palette = SettingsObservationProbe { _ = TerminalCommandPaletteView.SettingsInputs(controller) }

        // No palette action reads a status message or the recorder state.
        controller.statusMessage = "Saved"
        controller.keyboardRecordingActive.toggle()
        #expect(!palette.wasTold)

        controller.windowBorderScope = originalScope == .window ? .focusedSplit : .window
        #expect(palette.wasTold)
    }

    @Test(arguments: [(true, true, true), (false, true, false), (true, false, false)])
    func aPaneIsRenamedOnlyWhereSplitsShowLabels(_ labels: Bool, _ panes: Bool, _ shown: Bool) {
        #expect(TerminalCommandPaletteView.shouldShowSplitLabelCommand(
            splitPaneLabelsEnabled: labels, hasMultiplePanes: panes
        ) == shown)
    }

    @Test(arguments: [
        ("workspace:rename-split-label", true),
        ("workspace:toggle-scratchpad", true),
        ("search:action:workspace:toggle-scratchpad", true),
        // The row that opens the palette again on the Hosts query.
        (RemoteHostsPaletteRows.staticRow.id, true),
        ("settings:open", false),
        ("workspace:toggle-tab-sidebar", false),
        ("search:action:workspace:toggle-tab-sidebar", false),
    ])
    func onlyARowThatTakesTheKeyboardKeepsItFromTheTerminal(_ row: String, _ keeps: Bool) {
        #expect(TerminalCommandPaletteView.shouldSuppressSurfaceRefocusOnDismiss(for: row) == keeps)
    }

    private func borderRows(
        scope: WindowBorderScope = .window, colors: WindowBorderColorMode = .manual, fallback: Bool = false,
        theme: String? = nil, reduceMotion: Bool = false, differentiate: Bool = false
    ) -> [TerminalCommandPaletteView.WindowBorderActionSnapshot] {
        TerminalCommandPaletteView.buildWindowBorderActionSnapshots(
            borderEnabled: true, scope: scope, colorMode: colors, focusedPalette: .ocean, unfocusedPalette: .graphite,
            matchThemeUsesManualFallback: fallback, resolvedThemeName: theme,
            reduceMotion: reduceMotion, differentiateWithoutColor: differentiate
        )
    }

    @Test func matchThemeTakesThePaletteRowsOutOfTheWindowBorderRows() {
        #expect(borderRows().map { "\($0.id) \($0.title)" } == [
            "window-border:toggle Window Border: Toggle",
            "window-border:match-theme Window Border: Toggle Match Theme",
            "window-border:scope Window Border: Toggle Focused Pane",
            "window-border:cycle-focused Window Border: Cycle Focused Palette",
            "window-border:cycle-unfocused Window Border: Cycle Unfocused Palette",
            "window-border:accessibility-display Window Border: Open Accessibility Display Settings",
        ])
        #expect(borderRows(colors: .matchTheme).map(\.id) == [
            "window-border:toggle", "window-border:match-theme", "window-border:scope",
            "window-border:accessibility-display",
        ])
    }

    @Test func aWindowBorderRowDescribesTheStateItChanges() {
        func expect(
            _ row: String, in rows: [TerminalCommandPaletteView.WindowBorderActionSnapshot], says text: String,
            sourceLocation: SourceLocation = #_sourceLocation
        ) {
            #expect(rows.first { $0.id == "window-border:" + row }?.description == text, sourceLocation: sourceLocation)
        }
        expect("scope", in: borderRows(), says: "Outline the focused pane instead of the whole window")
        expect("scope", in: borderRows(scope: .focusedSplit), says: "Outline the whole window instead of the focused pane")
        expect("cycle-focused", in: borderRows(), says: "Focused palette: Ocean")
        expect("cycle-unfocused", in: borderRows(), says: "Unfocused palette: Graphite")
        expect("match-theme", in: borderRows(colors: .matchTheme, fallback: true),
               says: "Match Theme is on, but the theme is unresolved; currently using manual fallback colors")
        expect("match-theme", in: borderRows(colors: .matchTheme, theme: "Nebula Glow"),
               says: "Using active theme (Nebula Glow); switch to manual focused/unfocused palettes")
        expect("accessibility-display", in: borderRows(),
               says: "Open macOS Accessibility > Display for Reduce Motion and Differentiate Without Color.")
        expect("accessibility-display", in: borderRows(reduceMotion: true, differentiate: true),
               says: "Reduce Motion is on, so the border does not animate. Differentiate Without Color is on, so unfocused borders are dashed. Open macOS Accessibility > Display.")
    }

    @Test(arguments: [
        ("ocean", "cycle-focused"), ("graphite", "cycle-unfocused"), ("manual", "match-theme"),
        ("reduce motion", "accessibility-display"),
    ])
    func aWindowBorderRowIsFoundByWhatItChanges(_ word: String, _ row: String) {
        #expect(borderRows().filter { $0.searchTags.contains(word) }.map(\.id) == ["window-border:" + row])
    }
}
