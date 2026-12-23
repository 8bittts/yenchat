// YEN Overlay: command palette rows, update copy and configured commands.

import AppKit
import SwiftUI
import YENKit

extension TerminalCommandPaletteView {
    /// The notice that no update was found, a failure and the later steps have nothing to cancel.
    static func offersCancel(for state: UpdateState) -> Bool {
        switch state {
        case .checking, .updateAvailable, .downloading:
            return true
        default:
            return false
        }
    }

    /// The update row's copy, or nil for a state that a press cannot move on.
    /// A download and the restart that installs it are separate presses.
    static func updateActionCopy(for state: UpdateState) -> UpdateActionCopy? {
        switch state {
        case .updateAvailable:
            return UpdateActionCopy(
                action: .download,
                title: "Download Update",
                description: "Restart to Update installs it when the download is ready",
                iconName: "shippingbox.fill"
            )
        case let .installing(installing) where installing.appcastItem != nil:
            return UpdateActionCopy(
                action: .restart,
                title: UpdateAction.restart.title,
                description: "The update is ready to install",
                iconName: "power.circle"
            )
        default:
            return nil
        }
    }

    /// Engine rows, by action, whose title YEN's own rows already cover. A row
    /// the user adds for the same action has another title and stays.
    private static let engineRowTitlesYENProvides = [
        "prompt_tab_title": "Change Tab Title…",
        "prompt_surface_title": "Change Terminal Title…",
    ]

    /// The engine's titles that call a pane a split.
    private static let engineRowTitlesOfPanes: Set = [
        "Focus Split: Previous", "Focus Split: Next", "Focus Split: Left", "Focus Split: Right",
        "Focus Split: Up", "Focus Split: Down", "Toggle Split Zoom", "Equalize Splits",
    ]

    /// Such a row has the name of its shortcut, as in the menu and Settings. A row
    /// the user adds keeps its own words.
    private static func namingPanes(_ entry: YEN.Command) -> (title: String, description: String) {
        guard engineRowTitlesOfPanes.contains(entry.title),
              let shortcut = KeybindRegistry.defaults.first(where: { $0.action == entry.action }) else {
            return (entry.title, entry.description)
        }
        return (shortcut.displayName, entry.description.replacing("split", with: "pane"))
    }

    static func customCommands(
        entries: [YEN.Command],
        keyboardShortcutSymbols: (String) -> [String]?
    ) -> [CustomCommand] {
        entries
            .filter { $0.isSupported && engineRowTitlesYENProvides[$0.action] != $0.title }
            .enumerated()
            .map { index, entry in
                let words = namingPanes(entry)
                return CustomCommand(
                    index: index,
                    action: entry.action,
                    title: words.title,
                    description: withoutFinalStop(words.description),
                    symbols: keyboardShortcutSymbols(entry.action)
                )
            }
    }

    /// A description of one sentence loses its full stop, so the engine's texts
    /// read like YEN's.
    private static func withoutFinalStop(_ text: String) -> String {
        guard text.hasSuffix("."), !text.hasSuffix(".."), !text.contains(". ") else { return text }
        return String(text.dropLast())
    }

    /// Every action for an empty query, otherwise the actions that match, best first.
    static func rows(query: String, actions: [PaletteActionDescriptor]) -> [CommandOption] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !query.isEmpty else { return actions.map(\.commandOption) }
        return TerminalCommandPaletteSearchEngine.matches(query: query, actions: actions).map(\.searchOption)
    }
}
