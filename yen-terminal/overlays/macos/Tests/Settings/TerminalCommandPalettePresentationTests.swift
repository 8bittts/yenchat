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

        let rows = TerminalCommandPaletteView.rows(query: "   ", actions: actions)

        #expect(rows.map(\.id) == actions.map(\.id))
        #expect(rows.map(\.badge) == [nil, nil])
    }

    @Test func nonEmptyQueryShowsOnlyActionRowsInResultOrder() {
        let actions: [TerminalCommandPaletteView.PaletteActionDescriptor] = [
            action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape"),
            action(id: "other:action", title: "Other", description: "No match", leadingIcon: "circle"),
            TerminalCommandPaletteView.PaletteActionDescriptor(
                id: "terminal:usage",
                title: "Token Usage",
                subtitle: nil,
                description: "Show today's agent tokens, plan limits and top folders",
                symbols: nil,
                leadingIcon: nil,
                leadingColor: nil,
                badge: "1",
                emphasis: false,
                sortKey: nil,
                searchTags: ["s"]
            ) {},
        ]

        let rows = TerminalCommandPaletteView.rows(query: "s", actions: actions)

        #expect(rows.map(\.id) == ["search:action:terminal:usage", "search:action:settings:open"])
        #expect(rows.map(\.badge) == ["action", "action"])
        #expect(rows.map(\.leadingIcon) == ["command", "gearshape"])
        #expect(rows.map(\.subtitle) == [
            "Show today's agent tokens, plan limits and top folders", "Open Settings",
        ])
        #expect(rows[1].description == "Open Settings")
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

    /// YEN's own rows rename the tab and set the terminal title, so the engine's
    /// rows for the same 2 actions would show each action twice.
    @Test func engineRowsThatYENProvidesAreHidden() throws {
        let config = try TemporaryConfig("")
        let engineTitles = config.commandPaletteEntries.map(\.title)
        #expect(engineTitles.contains("Change Tab Title…"))
        #expect(engineTitles.contains("Change Terminal Title…"))

        let shown = TerminalCommandPaletteView.customCommands(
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

        let shown = TerminalCommandPaletteView.customCommands(
            entries: config.commandPaletteEntries,
            keyboardShortcutSymbols: { _ in nil }
        ).map(\.action)

        #expect(!shown.contains("show_on_screen_keyboard"))
        #expect(!shown.contains("open_config:new_window"))
        #expect(shown.contains("open_config:os_open"))
    }

    @Test func aRowTheUserAddsForTheSameActionStays() throws {
        let config = try TemporaryConfig("command-palette-entry = title:Name This Tab,action:prompt_tab_title")

        let shown = TerminalCommandPaletteView.customCommands(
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
}
