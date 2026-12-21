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
                    title: "Update YEN and Restart",
                    description: "Download and install the latest version",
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

    @Test func shellCommandBlueprintsHoldOnlyTerminalCommands() {
        let blueprints = TerminalCommandPaletteView.shellCommandBlueprints

        #expect(blueprints.map(\.id) == [
            "terminal:btop",
            "terminal:fastfetch",
            "terminal:sessions",
            "terminal:usage",
        ])
        #expect(blueprints.map(\.command) == ["btop", "fastfetch", "yen sessions", "yen usage"])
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

    @Test func browserActionDescriptorRegistersManualPreview() {
        var didLaunch = false
        let descriptor = TerminalCommandPaletteView.browserActionDescriptorForTesting {
            didLaunch = true
        }

        #expect(descriptor.id == "browser:open")
        #expect(descriptor.title == "Browser")
        #expect(descriptor.subtitle == "Native web preview window")
        #expect(descriptor.description == "Open a native WebKit window for docs, HTTPS URLs, and localhost dev servers")
        #expect(descriptor.leadingIcon == "globe")
        #expect(descriptor.searchTags.contains("browser"))
        #expect(descriptor.searchTags.contains("native web"))
        #expect(descriptor.searchTags.contains("web preview"))
        #expect(descriptor.searchTags.contains("docs"))
        #expect(descriptor.searchTags.contains("localhost"))
        #expect(descriptor.searchTags.contains("loopback"))
        #expect(descriptor.searchTags.contains("dev server"))

        descriptor.execute()
        #expect(didLaunch)
    }

    @Test func browserSplitActionDescriptorRegistersManualSplitPreview() {
        var didLaunch = false
        let descriptor = TerminalCommandPaletteView.browserSplitActionDescriptorForTesting {
            didLaunch = true
        }

        #expect(descriptor.id == "browser:open-split")
        #expect(descriptor.title == "Browser Split")
        #expect(descriptor.subtitle == "Native web preview beside this terminal")
        #expect(
            descriptor.description == "Open the native browser split for docs, HTTPS URLs, and localhost dev servers"
        )
        #expect(descriptor.leadingIcon == "rectangle.split.2x1")
        #expect(descriptor.searchTags.contains("browser"))
        #expect(descriptor.searchTags.contains("browser split"))
        #expect(descriptor.searchTags.contains("web preview"))
        #expect(descriptor.searchTags.contains("split"))
        #expect(descriptor.searchTags.contains("terminal browser"))
        #expect(descriptor.searchTags.contains("localhost"))
        #expect(descriptor.searchTags.contains("dev server"))

        descriptor.execute()
        #expect(didLaunch)
    }

    @Test func browserActionSearchRanksNativePreviewBeforeFileBrowser() {
        let actions = [
            action(
                id: "terminal:file-browser",
                title: "File Browser",
                description: "Launch file browser in the active terminal",
                leadingIcon: "folder",
                searchTags: ["files", "browser", "project", "workspace"]
            ),
            TerminalCommandPaletteView.browserActionDescriptorForTesting(),
        ]
        let searchResults = TerminalCommandPaletteSearchEngine.immediateResults(
            query: "browser",
            actions: actions.map(\.searchDescriptor)
        )

        let state = TerminalCommandPaletteView.presentationStateForTesting(
            query: "browser",
            paletteActions: actions,
            searchResults: searchResults
        )

        if case .action(let id)? = searchResults.first?.execution {
            #expect(id == "browser:open")
        } else {
            Issue.record("Expected Browser action to be the first search result")
        }
        #expect(state.displayedOptions.first?.id == "search:action:browser:open")
        #expect(state.displayedOptions.first?.title == "Browser")
    }

    @Test func browserActionsSearchByNativeWebAndTerminalSplitPhrases() {
        let actions = [
            TerminalCommandPaletteView.browserActionDescriptorForTesting(),
            TerminalCommandPaletteView.browserSplitActionDescriptorForTesting(),
        ]

        let nativeWebResults = TerminalCommandPaletteSearchEngine.immediateResults(
            query: "web preview",
            actions: actions.map(\.searchDescriptor)
        )
        if case .action(let id)? = nativeWebResults.first?.execution {
            #expect(id == "browser:open")
        } else {
            Issue.record("Expected Browser action for web preview query")
        }

        let terminalBrowserResults = TerminalCommandPaletteSearchEngine.immediateResults(
            query: "terminal browser",
            actions: actions.map(\.searchDescriptor)
        )
        if case .action(let id)? = terminalBrowserResults.first?.execution {
            #expect(id == "browser:open-split")
        } else {
            Issue.record("Expected Browser Split action for terminal browser query")
        }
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
