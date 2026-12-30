import Foundation
import SwiftUI
import Testing
@testable import YEN

@MainActor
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
        #expect(rows.map(\.badge) == ["1", nil])
        #expect(rows.map(\.leadingIcon) == [nil, "gearshape"])
        #expect(rows.map(\.subtitle) == [
            "Show today's agent tokens, plan limits and top folders", "Open Settings",
        ])
        #expect(rows[1].description == "Open Settings")
    }

    @Test func aHiddenPaletteBuildsNoCatalog() {
        var builds = 0
        let build = {
            builds += 1
            return [action(id: "settings:open", title: "Settings", description: "Open Settings", leadingIcon: "gearshape")]
        }
        #expect(TerminalCommandPaletteView.visibleActionCatalog(isPresented: false, build: build) == nil)
        #expect(builds == 0)
        #expect(TerminalCommandPaletteView.visibleActionCatalog(isPresented: true, build: build)?.count == 1)
    }

    /// YEN's own rows rename the tab and set the terminal title, so the engine's
    /// rows for the same 2 actions would show each action twice.
    @Test func engineRowsThatYENProvidesAreHidden() throws {
        let config = try TemporaryConfig("")
        let engineTitles = config.commandPaletteEntries.map(\.title)
        #expect(engineTitles.contains("Change Tab Title…"))
        #expect(engineTitles.contains("Change Terminal Title…"))

        let shown = shownRows(of: config).map(\.title)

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

        let shown = shownRows(of: config).map(\.action)

        #expect(!shown.contains("show_on_screen_keyboard"))
        #expect(!shown.contains("open_config:new_window"))
        #expect(shown.contains("open_config:os_open"))
    }

    /// YEN's own descriptions have no full stop, so a one-sentence text of the
    /// engine loses its own; a text of more sentences keeps every one.
    @Test func aDescriptionOfOneSentenceHasNoFullStop() throws {
        let config = try TemporaryConfig("""
        command-palette-entry = title:One,description:Does one thing.,action:new_tab
        command-palette-entry = title:Two,description:Does one thing. Then another.,action:new_tab
        """)
        #expect(config.commandPaletteEntries.contains { $0.title == "Clear Screen" && $0.description.hasSuffix(".") })

        let shown = Dictionary(shownRows(of: config).map { ($0.title, $0.description) }, uniquingKeysWith: { first, _ in first })

        #expect(shown["Clear Screen"]?.hasSuffix(".") == false)
        #expect(shown["One"] == "Does one thing")
        #expect(shown["Two"] == "Does one thing. Then another.")
    }

    /// The engine calls a pane a split. The palette finds a command under the name
    /// the menu and Settings give it.
    @Test func engineRowsNameAPaneAsTheMenuDoes() throws {
        let shown = shownRows(of: try TemporaryConfig("command-palette-entry = title:My Split,action:toggle_split_zoom"))
        let titles = Set(shown.map(\.title))

        #expect(titles.isSuperset(of: ["Select Pane Below", "Select Next Pane", "Zoom Pane", "Equalize Panes", "Split Right"]))
        #expect(titles.contains("My Split"))
        let splitAsAThing = /(?i)\b(focus|toggle|equalize|the|previous|next|current|all) splits?\b/
        #expect(shown.filter { $0.title.contains(splitAsAThing) || $0.description.contains(splitAsAThing) }.map(\.title) == [])
    }

    @Test func aRowTheUserAddsForTheSameActionStays() throws {
        let config = try TemporaryConfig("command-palette-entry = title:Name This Tab,action:prompt_tab_title")

        let shown = shownRows(of: config).map(\.title)

        #expect(shown.contains("Name This Tab"))
        #expect(!shown.contains("Change Tab Title…"))
    }

    @Test func dismissalOnlyRestoresFocusForKeyTerminalWindow() {
        func restores(suppressed: Bool, windowIsKey: Bool) -> Bool {
            TerminalCommandPaletteView.shouldRestoreSurfaceFocusOnDismiss(
                suppressSurfaceRefocusOnDismiss: suppressed, surfaceWindowIsKey: windowIsKey
            )
        }
        #expect(restores(suppressed: false, windowIsKey: true))
        #expect(!restores(suppressed: false, windowIsKey: false))
        #expect(!restores(suppressed: true, windowIsKey: true))
    }

    private func shownRows(of config: YEN.Config) -> [TerminalCommandPaletteView.CustomCommand] {
        TerminalCommandPaletteView.customCommands(
            entries: config.commandPaletteEntries, keyboardShortcutSymbols: { _ in nil }
        )
    }

    private func action(
        id: String,
        title: String,
        description: String,
        leadingIcon: String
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
            searchTags: []
        ) {}
    }
}
