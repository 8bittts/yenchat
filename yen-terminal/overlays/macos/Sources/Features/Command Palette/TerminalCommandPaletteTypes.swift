// YEN Overlay: command palette descriptors and their static rules.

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

    struct UpdateActionCopy: Equatable {
        let action: UpdateAction
        let title: String
        let description: String
        let iconName: String
    }

    /// A command-palette-entry of the configuration.
    struct CustomCommand {
        let index: Int
        let action: String
        let title: String
        let description: String
        let symbols: [String]?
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
        /// Breaks score ties in place of the title. Only the Hosts rows set it,
        /// to keep their shared order (`RemoteHostsPaletteRows.orderKey`).
        var orderKey: String? = nil
        let execute: () -> Void

        /// The row for an empty query.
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

        /// The row for a query this action matches.
        var searchOption: CommandOption {
            CommandOption(
                id: "search:action:\(id)",
                title: title,
                subtitle: subtitle ?? description,
                description: description,
                symbols: symbols,
                leadingIcon: leadingIcon ?? "command",
                leadingColor: leadingColor,
                badge: "action",
                emphasis: emphasis,
                action: execute
            )
        }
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
            description: "Open Settings on the General pane, with the workspace and panes",
            leadingIcon: SettingsPane.general.symbolName,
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

    static let renameTabSearchTags = ["tab", "title", "rename", "tab title", "window title", "name"]

    static func shouldShowTabSidebarCommand(tabSidebarEnabled: Bool) -> Bool {
        tabSidebarEnabled
    }

    static func shouldShowSplitLabelCommand(
        splitPaneLabelsEnabled: Bool,
        hasMultiplePanes: Bool
    ) -> Bool {
        splitPaneLabelsEnabled && hasMultiplePanes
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

    /// Static shell-command palette entries, each typed into the active terminal.
    static let shellCommandBlueprints: [TerminalCommandBlueprint] = [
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

#if DEBUG
    static func terminalCommandInputSteps(for command: String) -> [TerminalCommandInputStep] {
        TerminalSurfaceCommandLauncher.commandInputSteps(for: command).map {
            TerminalCommandInputStep(key: $0.key, text: $0.text)
        }
    }
#endif

}
