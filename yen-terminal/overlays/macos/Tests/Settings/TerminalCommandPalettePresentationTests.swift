import Foundation
import SwiftUI
import Testing
@testable import YEN

struct TerminalCommandPalettePresentationTests {
    @Test func emptyQueryKeepsLauncherActions() {
        let actions = [
            action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape"),
            action(id: "workspace:toggle-tab-sidebar", title: "Toggle Tab Sidebar", description: "Show or hide the vertical tab sidebar", leadingIcon: "sidebar.left"),
        ]

        let state = TerminalCommandPaletteView.presentationStateForTesting(
            query: "   ",
            paletteActions: actions,
            searchResults: [
                TerminalCommandPaletteSearchResult(
                    source: .action,
                    score: 300,
                    targetKey: "Toggle Tab Sidebar",
                    previewKey: "Show or hide the vertical tab sidebar",
                    title: "Toggle Tab Sidebar",
                    subtitle: nil,
                    execution: .action(id: "workspace:toggle-tab-sidebar")
                ),
            ]
        )

        #expect(state.displayedOptions.map(\.id) == actions.map(\.id))
        #expect(state.displayedOptions.map(\.badge) == [nil, nil])
        #expect(state.emptyStateText == "No matches")
    }

    @Test func nonEmptyQueryShowsOnlyActionRowsInResultOrder() {
        let actions: [TerminalCommandPaletteView.PaletteActionDescriptor] = [
            action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape"),
            TerminalCommandPaletteView.PaletteActionDescriptor(
                id: "terminal:usage",
                title: "Token Usage",
                subtitle: nil,
                description: "Show today's agent tokens, plan limits and top folders",
                symbols: nil,
                leadingIcon: nil,
                leadingColor: nil,
                badge: nil,
                emphasis: false,
                sortKey: nil,
                searchTags: ["usage"]
            ) {},
        ]
        let results: [TerminalCommandPaletteSearchResult] = [
            TerminalCommandPaletteSearchResult(
                source: .action,
                score: 310,
                targetKey: "Token Usage",
                previewKey: "usage",
                title: "Token Usage",
                subtitle: nil,
                execution: .action(id: "terminal:usage")
            ),
            TerminalCommandPaletteSearchResult(
                source: .action,
                score: 250,
                targetKey: "Settings",
                previewKey: "Open Settings",
                title: "Settings",
                subtitle: "Open Settings",
                execution: .action(id: "settings:open")
            ),
            // A result whose action left the catalog shows no row.
            TerminalCommandPaletteSearchResult(
                source: .action,
                score: 200,
                targetKey: "Gone",
                previewKey: "gone",
                title: "Gone",
                subtitle: nil,
                execution: .action(id: "gone:action")
            ),
        ]

        let state = TerminalCommandPaletteView.presentationStateForTesting(
            query: "s",
            paletteActions: actions,
            searchResults: results
        )

        #expect(state.displayedOptions.map(\.id) == ["search:action:terminal:usage", "search:action:settings:open"])
        #expect(state.displayedOptions.map(\.badge) == ["action", "action"])
        #expect(state.displayedOptions.map(\.leadingIcon) == ["command", "gearshape"])
        #expect(state.displayedOptions[1].description == "Open Settings")
        #expect(state.emptyStateText == "No matches")
    }

    @Test func nonEmptyQueryWithoutMatchesShowsNoMatches() {
        let state = TerminalCommandPaletteView.presentationStateForTesting(
            query: "verify",
            paletteActions: [action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape")],
            searchResults: []
        )

        #expect(state.displayedOptions.isEmpty)
        #expect(state.emptyStateText == "No matches")
    }

    @Test func hiddenPaletteSkipsCatalogConstructionUntilPresented() {
        var buildCount = 0

        let hiddenCatalog = TerminalCommandPaletteView.visibleActionCatalog(isPresented: false) {
            buildCount += 1
            return [action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape")]
        }

        #expect(hiddenCatalog == nil)
        #expect(buildCount == 0)

        let visibleCatalog = TerminalCommandPaletteView.visibleActionCatalog(isPresented: true) {
            buildCount += 1
            return [action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape")]
        }

        #expect(visibleCatalog?.map(\.id) == ["settings:open"])
        #expect(buildCount == 1)
    }

    @Test func actionCatalogInvalidationKeyTracksExplicitInputsOnly() {
        let firstSurface = NSObject()
        let secondSurface = NSObject()
        let base = actionCatalogInvalidationKey(
            jumpTargets: [
                jumpTargetKey(for: firstSurface),
            ]
        )

        #expect(
            base == actionCatalogInvalidationKey(
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                isPresented: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                workingDirectory: "/repo/other",
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                jumpTargets: [
                    jumpTargetKey(for: secondSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                jumpTargets: [
                    jumpTargetKey(for: firstSurface, title: "Deploy", subtitle: "~/deploy", tabColor: .green),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                updateAction: TerminalCommandPaletteView.ActionCatalogUpdateKey(
                    title: "Download Update",
                    description: "Restart to Update installs it when the download is ready",
                    iconName: "shippingbox.fill",
                    badge: "2.0",
                    isCancellable: true
                ),
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                tabSidebarEnabled: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                splitPaneLabelsEnabled: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                hasActiveTerminalController: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                hasMultiplePanes: true,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                scratchpadEnabled: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderEnabled: false,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderScope: .focusedSplit,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderColorMode: .matchTheme,
                windowBorderResolvedThemeName: "Solarized",
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderFocusedPalette: .ocean,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderUnfocusedPalette: .sunrise,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                windowBorderMatchThemeUsesManualFallback: true,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                reduceMotion: true,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                differentiateWithoutColor: true,
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
        #expect(
            base != actionCatalogInvalidationKey(
                customCommands: [
                    TerminalCommandPaletteView.ActionCatalogCustomCommandKey(
                        index: 0,
                        action: "new_window",
                        title: "New Window",
                        description: "Open a new terminal window",
                        symbols: ["⌘", "N"]
                    ),
                ],
                jumpTargets: [
                    jumpTargetKey(for: firstSurface),
                ]
            )
        )
    }

    /// YEN's own rows rename the tab and set the terminal title, so the engine's
    /// rows for the same 2 actions would show each action twice.
    @Test func engineRowsThatYENProvidesAreHidden() throws {
        let config = try TemporaryConfig("")
        let engineTitles = config.commandPaletteEntries.map(\.title)
        #expect(engineTitles.contains("Change Tab Title…"))
        #expect(engineTitles.contains("Change Terminal Title…"))

        let shown = TerminalCommandPaletteView.customCommandInvalidationKeys(
            entries: config.commandPaletteEntries,
            keyboardShortcutSymbols: { _ in nil }
        ).map(\.title)

        #expect(!shown.contains("Change Tab Title…"))
        #expect(!shown.contains("Change Terminal Title…"))
        #expect(shown.contains("New Tab"))
    }

    /// A row must do what it says. macOS has no on-screen keyboard action, and
    /// YEN opens the config file only in the default editor.
    @Test func engineRowsThatDoNothingOnMacOSAreHidden() throws {
        let config = try TemporaryConfig("")
        #expect(config.commandPaletteEntries.map(\.action).contains("show_on_screen_keyboard"))
        #expect(config.commandPaletteEntries.map(\.action).contains("open_config:new_window"))

        let shown = TerminalCommandPaletteView.customCommandInvalidationKeys(
            entries: config.commandPaletteEntries,
            keyboardShortcutSymbols: { _ in nil }
        ).map(\.action)

        #expect(!shown.contains("show_on_screen_keyboard"))
        #expect(!shown.contains("open_config:new_window"))
        #expect(shown.contains("open_config:os_open"))
    }

    @Test func aRowTheUserAddsForTheSameActionStays() throws {
        let config = try TemporaryConfig("command-palette-entry = title:Name This Tab,action:prompt_tab_title")

        let shown = TerminalCommandPaletteView.customCommandInvalidationKeys(
            entries: config.commandPaletteEntries,
            keyboardShortcutSymbols: { _ in nil }
        ).map(\.title)

        #expect(shown.contains("Name This Tab"))
        #expect(!shown.contains("Change Tab Title…"))
    }

    @Test func shellCommandBlueprintsHoldOnlyTerminalCommands() {
        let blueprints = TerminalCommandPaletteView.shellCommandBlueprints

        #expect(blueprints.map(\.id) == [
            "terminal:sessions",
            "terminal:usage",
        ])
        #expect(blueprints.map(\.command) == ["yen sessions", "yen usage"])
        #expect(blueprints.allSatisfy { !$0.title.hasPrefix("IDE") })
    }

    @Test func terminalCommandInputStepsPreserveFlagsAndDigits() {
        for blueprint in TerminalCommandPaletteView.shellCommandBlueprints {
            let rendered = TerminalCommandPaletteView
                .terminalCommandInputSteps(for: blueprint.command)
                .map(\.text)
                .joined()
            #expect(rendered == blueprint.command)
        }

        for command in ["git log --oneline -n 20", "ls -la --color=auto", "yen sessions --json"] {
            let rendered = TerminalCommandPaletteView
                .terminalCommandInputSteps(for: command)
                .map(\.text)
                .joined()
            #expect(rendered == command)
        }
    }

    @Test func dismissalOnlyRestoresFocusForKeyTerminalWindow() {
        #expect(
            TerminalCommandPaletteView.shouldRestoreSurfaceFocusOnDismiss(
                suppressSurfaceRefocusOnDismiss: false,
                surfaceWindowIsKey: true
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldRestoreSurfaceFocusOnDismiss(
                suppressSurfaceRefocusOnDismiss: false,
                surfaceWindowIsKey: false
            )
        )
        #expect(
            !TerminalCommandPaletteView.shouldRestoreSurfaceFocusOnDismiss(
                suppressSurfaceRefocusOnDismiss: true,
                surfaceWindowIsKey: true
            )
        )
    }

    private func action(
        id: String,
        title: String,
        description: String,
        leadingIcon: String,
        searchTags: [String] = []
    ) -> TerminalCommandPaletteView.PaletteActionDescriptor {
        TerminalCommandPaletteView.PaletteActionDescriptor(
            id: id,
            title: title,
            subtitle: nil,
            description: description,
            symbols: nil,
            leadingIcon: leadingIcon,
            leadingColor: nil,
            badge: nil,
            emphasis: false,
            sortKey: nil,
            searchTags: searchTags
        ) {}
    }

    private func actionCatalogInvalidationKey(
        isPresented: Bool = true,
        workingDirectory: String? = "/repo",
        updateAction: TerminalCommandPaletteView.ActionCatalogUpdateKey? = nil,
        tabSidebarEnabled: Bool = true,
        splitPaneLabelsEnabled: Bool = true,
        hasActiveTerminalController: Bool = true,
        hasMultiplePanes: Bool = false,
        scratchpadEnabled: Bool = true,
        windowBorderEnabled: Bool = true,
        windowBorderScope: WindowBorderScope = .window,
        windowBorderColorMode: WindowBorderColorMode = .manual,
        windowBorderFocusedPalette: WindowBorderPalette = .aurora,
        windowBorderUnfocusedPalette: WindowBorderPalette = .graphite,
        windowBorderMatchThemeUsesManualFallback: Bool = false,
        windowBorderResolvedThemeName: String? = "Nebula",
        reduceMotion: Bool = false,
        differentiateWithoutColor: Bool = false,
        customCommands: [TerminalCommandPaletteView.ActionCatalogCustomCommandKey] = [],
        jumpTargets: [TerminalCommandPaletteView.ActionCatalogJumpTargetKey] = []
    ) -> TerminalCommandPaletteView.ActionCatalogInvalidationKey {
        TerminalCommandPaletteView.actionCatalogInvalidationKeyForTesting(
            isPresented: isPresented,
            workingDirectory: workingDirectory,
            jumpTargets: jumpTargets,
            updateAction: updateAction,
            tabSidebarEnabled: tabSidebarEnabled,
            splitPaneLabelsEnabled: splitPaneLabelsEnabled,
            hasActiveTerminalController: hasActiveTerminalController,
            hasMultiplePanes: hasMultiplePanes,
            scratchpadEnabled: scratchpadEnabled,
            windowBorderEnabled: windowBorderEnabled,
            windowBorderScope: windowBorderScope,
            windowBorderColorMode: windowBorderColorMode,
            windowBorderFocusedPalette: windowBorderFocusedPalette,
            windowBorderUnfocusedPalette: windowBorderUnfocusedPalette,
            windowBorderMatchThemeUsesManualFallback: windowBorderMatchThemeUsesManualFallback,
            windowBorderResolvedThemeName: windowBorderResolvedThemeName,
            reduceMotion: reduceMotion,
            differentiateWithoutColor: differentiateWithoutColor,
            customCommands: customCommands
        )
    }

    private func jumpTargetKey(
        for surface: NSObject,
        title: String = "Build",
        subtitle: String? = "~/repo",
        tabColor: TerminalTabColor = .blue
    ) -> TerminalCommandPaletteView.ActionCatalogJumpTargetKey {
        TerminalCommandPaletteView.ActionCatalogJumpTargetKey(
            objectID: ObjectIdentifier(surface),
            title: title,
            subtitle: subtitle,
            tabColor: tabColor
        )
    }
}
