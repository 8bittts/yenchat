// YEN Overlay: command palette descriptor and invalidation-key types.

import AppKit
import SwiftUI
import YENKit

extension TerminalCommandPaletteView {
    struct SettingsDeepLinkDefinition: Equatable {
        let id: String
        let title: String
        let description: String
        let leadingIcon: String
        let pane: SettingsPane
    }

    struct WindowBorderActionSnapshot: Equatable {
        let id: String
        let title: String
        let description: String
        let leadingIcon: String
        let searchTags: [String]
    }

    struct ActionCatalogJumpTargetKey: Equatable {
        let objectID: ObjectIdentifier
        let title: String
        let subtitle: String?
        let tabColor: TerminalTabColor

        init(
            objectID: ObjectIdentifier,
            title: String,
            subtitle: String?,
            tabColor: TerminalTabColor
        ) {
            self.objectID = objectID
            self.title = title
            self.subtitle = subtitle
            self.tabColor = tabColor
        }

        init(snapshot: TerminalCommandPaletteJumpTargetSnapshot) {
            self.init(
                objectID: snapshot.objectID,
                title: snapshot.title,
                subtitle: snapshot.subtitle,
                tabColor: snapshot.tabColor
            )
        }
    }

    struct ActionCatalogUpdateKey: Equatable {
        /// Nil when the state is not installable — the catalog then only offers
        /// the cancel command (upstream ccb08f35).
        let title: String?
        let description: String?
        let iconName: String?
        let badge: String?
        let isCancellable: Bool
    }

    struct ActionCatalogCustomCommandKey: Equatable {
        let index: Int
        let action: String
        let title: String
        let description: String
        let symbols: [String]?
    }

    struct ActionCatalogWindowBorderKey: Equatable {
        let enabled: Bool
        let scope: WindowBorderScope
        let colorMode: WindowBorderColorMode
        let focusedPalette: WindowBorderPalette
        let unfocusedPalette: WindowBorderPalette
        let matchThemeUsesManualFallback: Bool
        let resolvedThemeName: String?
        let reduceMotion: Bool
        let differentiateWithoutColor: Bool
    }

    struct ActionCatalogAvailabilityKey: Equatable {
        let updateAction: ActionCatalogUpdateKey?
        let tabSidebarEnabled: Bool
        let splitPaneLabelsEnabled: Bool
        let hasActiveTerminalController: Bool
        let hasMultiplePanes: Bool
        let scratchpadEnabled: Bool
        let windowBorder: ActionCatalogWindowBorderKey
        let customCommands: [ActionCatalogCustomCommandKey]
    }

    struct ActionCatalogInvalidationKey: Equatable {
        let isPresented: Bool
        let workingDirectory: String?
        let jumpTargets: [ActionCatalogJumpTargetKey]
        let availability: ActionCatalogAvailabilityKey
        let hosts: [RemoteHostsPaletteEntry]
    }

    struct PaletteActionDescriptor {
        let id: String
        let title: String
        let subtitle: String?
        let description: String?
        let symbols: [String]?
        let leadingIcon: String?
        let leadingColor: Color?
        let badge: String?
        let emphasis: Bool
        let sortKey: ObjectIdentifier?
        let searchTags: [String]
        var orderKey: String? = nil
        let execute: () -> Void

        var searchDescriptor: TerminalCommandPaletteActionSearchDescriptor {
            TerminalCommandPaletteActionSearchDescriptor(
                id: id,
                title: title,
                subtitle: subtitle,
                description: description,
                searchTags: searchTags,
                orderKey: orderKey
            )
        }

        var commandOption: CommandOption {
            CommandOption(
                id: id,
                title: title,
                subtitle: subtitle,
                description: description,
                symbols: symbols,
                leadingIcon: leadingIcon,
                leadingColor: leadingColor,
                badge: badge,
                emphasis: emphasis,
                sortKey: sortKey,
                action: execute
            )
        }
    }

    struct PalettePresentationState {
        let displayedOptions: [CommandOption]
        let emptyStateText: String
    }

    struct TerminalCommandBlueprint: Equatable {
        let id: String
        let title: String
        let description: String
        let leadingIcon: String
        let searchTags: [String]
        let command: String
    }

    struct TerminalCommandInputStep: Equatable {
        let key: YEN.Input.Key
        let text: String
    }

    static let settingsDeepLinkDefinitions: [SettingsDeepLinkDefinition] = [
        .init(
            id: "settings:appearance",
            title: "Settings: Appearance",
            description: "Open Settings on the Appearance pane, with themes, text and the window",
            leadingIcon: SettingsPane.appearance.symbolName,
            pane: .appearance
        ),
        .init(
            id: "settings:general",
            title: "Settings: General",
            description: "Open Settings on the General pane, with the workspace and links",
            leadingIcon: SettingsPane.general.symbolName,
            pane: .general
        ),
        .init(
            id: "settings:general:pane-labels",
            title: "Settings: Pane Labels",
            description: "Open General settings for pane labels",
            leadingIcon: "tag",
            pane: .general
        ),
        .init(
            id: "settings:notifications",
            title: "Settings: Notifications",
            description: "Open Settings on the Notifications pane",
            leadingIcon: SettingsPane.notifications.symbolName,
            pane: .notifications
        ),
        .init(
            id: "settings:dictation",
            title: "Settings: Dictation",
            description: "Open Settings on the Dictation pane",
            leadingIcon: SettingsPane.dictation.symbolName,
            pane: .dictation
        ),
        .init(
            id: "settings:shortcuts",
            title: "Settings: Shortcuts",
            description: "Open Settings on the Shortcuts pane",
            leadingIcon: SettingsPane.shortcuts.symbolName,
            pane: .shortcuts
        ),
    ]

    static func openSettingsDeepLink(_ deepLink: SettingsDeepLinkDefinition) {
        SettingsController.shared.show(pane: deepLink.pane)
    }

    static func jumpDisplayTitle(terminalTitle: String, titleOverride: String?) -> String {
        if let titleOverride, !titleOverride.isEmpty {
            return titleOverride
        }
        if !terminalTitle.isEmpty {
            return terminalTitle
        }
        return "Untitled"
    }

    static func shouldShowScratchpadCommand(scratchpadEnabled: Bool) -> Bool {
        scratchpadEnabled
    }

    static func shouldShowTabSidebarCommand(tabSidebarEnabled: Bool) -> Bool {
        tabSidebarEnabled
    }

    static func shouldShowSplitLabelCommand(
        splitPaneLabelsEnabled: Bool,
        hasMultiplePanes: Bool
    ) -> Bool {
        splitPaneLabelsEnabled && hasMultiplePanes
    }

    static func browserActionDescriptorForTesting(
        launcher: @escaping () -> Void = {}
    ) -> PaletteActionDescriptor {
        browserActionDescriptor(launcher: launcher)
    }

    static func browserSplitActionDescriptorForTesting(
        launcher: @escaping () -> Void = {}
    ) -> PaletteActionDescriptor {
        browserSplitActionDescriptor(launcher: launcher)
    }

    static func canonicalActionID(for optionID: String) -> String {
        let searchActionPrefix = "search:action:"
        guard optionID.hasPrefix(searchActionPrefix) else {
            return optionID
        }
        return String(optionID.dropFirst(searchActionPrefix.count))
    }

    static func shouldSuppressSurfaceRefocusOnDismiss(for optionID: String) -> Bool {
        let actionID = canonicalActionID(for: optionID)
        switch actionID {
        case "workspace:rename-split-label", "workspace:toggle-scratchpad", RemoteHostsPaletteRows.staticRow.id:
            return true
        default:
            return false
        }
    }

    static func visibleActionCatalog(
        isPresented: Bool,
        build: () -> [PaletteActionDescriptor]
    ) -> [PaletteActionDescriptor]? {
        guard isPresented else { return nil }
        return build()
    }

    static func shouldRestoreSurfaceFocusOnDismiss(
        suppressSurfaceRefocusOnDismiss: Bool,
        surfaceWindowIsKey: Bool
    ) -> Bool {
        !suppressSurfaceRefocusOnDismiss && surfaceWindowIsKey
    }

    static func browserActionDescriptor(
        launcher: @escaping () -> Void
    ) -> PaletteActionDescriptor {
        PaletteActionDescriptor(
            id: "browser:open",
            title: "Browser",
            subtitle: "Native web preview window",
            description: "Open a native WebKit window for docs, HTTPS URLs, and localhost dev servers",
            symbols: nil,
            leadingIcon: "globe",
            leadingColor: nil,
            badge: nil,
            emphasis: false,
            sortKey: nil,
            searchTags: [
                "browser",
                "native browser",
                "native web",
                "web",
                "web preview",
                "webkit",
                "preview",
                "docs",
                "url",
                "site",
                "localhost",
                "loopback",
                "dev server",
            ],
            execute: launcher
        )
    }

    static func browserSplitActionDescriptor(
        launcher: @escaping () -> Void
    ) -> PaletteActionDescriptor {
        PaletteActionDescriptor(
            id: "browser:open-split",
            title: "Browser Split",
            subtitle: "Native web preview beside this terminal",
            description: "Open the native browser split for docs, HTTPS URLs, and localhost dev servers",
            symbols: nil,
            leadingIcon: "rectangle.split.2x1",
            leadingColor: nil,
            badge: nil,
            emphasis: false,
            sortKey: nil,
            searchTags: [
                "browser",
                "browser split",
                "native browser",
                "native web",
                "web",
                "web preview",
                "webkit",
                "preview",
                "docs",
                "url",
                "site",
                "localhost",
                "loopback",
                "dev server",
                "split",
                "terminal browser",
                "terminal split",
                "side by side",
                "pane",
            ],
            execute: launcher
        )
    }

    /// Static shell-command palette entries, each typed into the active terminal.
    static let shellCommandBlueprints: [TerminalCommandBlueprint] = [
        TerminalCommandBlueprint(
            id: "terminal:btop",
            title: "btop",
            description: "Open system monitor",
            leadingIcon: "chart.bar.xaxis",
            searchTags: ["btop", "monitor", "system", "performance"],
            command: "btop"
        ),
        TerminalCommandBlueprint(
            id: "terminal:fastfetch",
            title: "fastfetch",
            description: "Show system information summary",
            leadingIcon: "desktopcomputer",
            searchTags: ["fastfetch", "system", "info", "summary"],
            command: "fastfetch"
        ),
        TerminalCommandBlueprint(
            id: "terminal:sessions",
            title: "Persistent Sessions",
            description: "List sessions that keep running when YEN quits",
            leadingIcon: "rectangle.stack",
            searchTags: ["sessions", "persistent", "detached", "attach", "background", "zmx"],
            command: "yen sessions"
        ),
        TerminalCommandBlueprint(
            id: "terminal:usage",
            title: "Token Usage",
            description: "Show today's agent tokens, plan limits and top folders",
            leadingIcon: "gauge.with.dots.needle.bottom.50percent",
            searchTags: ["usage", "tokens", "limits", "claude", "codex", "grok", "opencode", "agents"],
            command: "yen usage"
        ),
    ]

    static func terminalCommandInputSteps(for command: String) -> [TerminalCommandInputStep] {
        TerminalSurfaceCommandLauncher.commandInputSteps(for: command).map {
            TerminalCommandInputStep(key: $0.key, text: $0.text)
        }
    }

}
