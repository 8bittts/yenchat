// YEN Overlay: command palette search-result presentation mapping.

import AppKit
import SwiftUI
import YENKit

extension TerminalCommandPaletteView {
#if DEBUG
    static func presentationStateForTesting(
        query: String,
        paletteActions: [PaletteActionDescriptor],
        searchResults: [TerminalCommandPaletteSearchResult]
    ) -> PalettePresentationState {
        presentationState(
            query: query,
            paletteActions: paletteActions,
            searchResults: searchResults
        )
    }

    static func actionCatalogInvalidationKeyForTesting(
        isPresented: Bool,
        workingDirectory: String?,
        jumpTargets: [ActionCatalogJumpTargetKey],
        updateAction: ActionCatalogUpdateKey?,
        tabSidebarEnabled: Bool,
        splitPaneLabelsEnabled: Bool,
        hasActiveTerminalController: Bool,
        hasMultiplePanes: Bool,
        scratchpadEnabled: Bool,
        windowBorderEnabled: Bool,
        windowBorderScope: WindowBorderScope,
        windowBorderColorMode: WindowBorderColorMode,
        windowBorderFocusedPalette: WindowBorderPalette,
        windowBorderUnfocusedPalette: WindowBorderPalette,
        windowBorderMatchThemeUsesManualFallback: Bool,
        windowBorderResolvedThemeName: String?,
        reduceMotion: Bool,
        differentiateWithoutColor: Bool,
        customCommands: [ActionCatalogCustomCommandKey],
        hosts: [RemoteHostsPaletteEntry] = []
    ) -> ActionCatalogInvalidationKey {
        actionCatalogInvalidationKey(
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
            customCommands: customCommands,
            hosts: hosts
        )
    }

    static func windowBorderActionSnapshotsForTesting(
        borderEnabled: Bool,
        scope: WindowBorderScope,
        colorMode: WindowBorderColorMode,
        focusedPalette: WindowBorderPalette,
        unfocusedPalette: WindowBorderPalette,
        matchThemeUsesManualFallback: Bool,
        resolvedThemeName: String?,
        reduceMotion: Bool,
        differentiateWithoutColor: Bool
    ) -> [WindowBorderActionSnapshot] {
        buildWindowBorderActionSnapshots(
            borderEnabled: borderEnabled,
            scope: scope,
            colorMode: colorMode,
            focusedPalette: focusedPalette,
            unfocusedPalette: unfocusedPalette,
            matchThemeUsesManualFallback: matchThemeUsesManualFallback,
            resolvedThemeName: resolvedThemeName,
            reduceMotion: reduceMotion,
            differentiateWithoutColor: differentiateWithoutColor
        )
    }
#endif

    static func actionCatalogInvalidationKey(
        isPresented: Bool,
        workingDirectory: String?,
        jumpTargets: [ActionCatalogJumpTargetKey],
        updateAction: ActionCatalogUpdateKey?,
        tabSidebarEnabled: Bool,
        splitPaneLabelsEnabled: Bool,
        hasActiveTerminalController: Bool,
        hasMultiplePanes: Bool,
        scratchpadEnabled: Bool,
        windowBorderEnabled: Bool,
        windowBorderScope: WindowBorderScope,
        windowBorderColorMode: WindowBorderColorMode,
        windowBorderFocusedPalette: WindowBorderPalette,
        windowBorderUnfocusedPalette: WindowBorderPalette,
        windowBorderMatchThemeUsesManualFallback: Bool,
        windowBorderResolvedThemeName: String?,
        reduceMotion: Bool,
        differentiateWithoutColor: Bool,
        customCommands: [ActionCatalogCustomCommandKey],
        hosts: [RemoteHostsPaletteEntry] = []
    ) -> ActionCatalogInvalidationKey {
        ActionCatalogInvalidationKey(
            isPresented: isPresented,
            workingDirectory: workingDirectory,
            jumpTargets: jumpTargets,
            availability: ActionCatalogAvailabilityKey(
                updateAction: updateAction,
                tabSidebarEnabled: tabSidebarEnabled,
                splitPaneLabelsEnabled: splitPaneLabelsEnabled,
                hasActiveTerminalController: hasActiveTerminalController,
                hasMultiplePanes: hasMultiplePanes,
                scratchpadEnabled: scratchpadEnabled,
                windowBorder: ActionCatalogWindowBorderKey(
                    enabled: windowBorderEnabled,
                    scope: windowBorderScope,
                    colorMode: windowBorderColorMode,
                    focusedPalette: windowBorderFocusedPalette,
                    unfocusedPalette: windowBorderUnfocusedPalette,
                    matchThemeUsesManualFallback: windowBorderMatchThemeUsesManualFallback,
                    resolvedThemeName: windowBorderResolvedThemeName,
                    reduceMotion: reduceMotion,
                    differentiateWithoutColor: differentiateWithoutColor
                ),
                customCommands: customCommands
            ),
            hosts: hosts
        )
    }

    static func updateActionInvalidationKey(
        from updateViewModel: UpdateViewModel?
    ) -> ActionCatalogUpdateKey? {
        guard let updateViewModel else { return nil }

        let copy = updateActionCopy(for: updateViewModel.state)
        let isCancellable = offersCancel(for: updateViewModel.state)
        guard copy != nil || isCancellable else { return nil }

        return ActionCatalogUpdateKey(
            title: copy?.title,
            description: copy?.description,
            iconName: copy?.iconName,
            badge: copy == nil ? nil : updateViewModel.badge,
            isCancellable: isCancellable
        )
    }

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

    static func customCommandInvalidationKeys(
        entries: [YEN.Command],
        keyboardShortcutSymbols: (String) -> [String]?
    ) -> [ActionCatalogCustomCommandKey] {
        entries
            .filter { $0.isSupported && engineRowTitlesYENProvides[$0.action] != $0.title }
            .enumerated()
            .map { index, entry in
                ActionCatalogCustomCommandKey(
                    index: index,
                    action: entry.action,
                    title: entry.title,
                    description: entry.description,
                    symbols: keyboardShortcutSymbols(entry.action)
                )
            }
    }

    static func presentationState(
        query: String,
        paletteActions: [PaletteActionDescriptor],
        searchResults: [TerminalCommandPaletteSearchResult]
    ) -> PalettePresentationState {
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let actionLookup = Dictionary(paletteActions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let displayedOptions = displayedOptions(
            trimmedQuery: trimmedQuery,
            paletteActions: paletteActions,
            actionLookup: actionLookup,
            searchResults: searchResults
        )
        return PalettePresentationState(
            displayedOptions: displayedOptions,
            emptyStateText: "No matches"
        )
    }

    private static func displayedOptions(
        trimmedQuery: String,
        paletteActions: [PaletteActionDescriptor],
        actionLookup: [String: PaletteActionDescriptor],
        searchResults: [TerminalCommandPaletteSearchResult]
    ) -> [CommandOption] {
        if trimmedQuery.isEmpty {
            return paletteActions.map(\.commandOption)
        }

        return searchResults.compactMap { result in
            commandOption(for: result, actionLookup: actionLookup)
        }
    }

    private static func commandOption(
        for result: TerminalCommandPaletteSearchResult,
        actionLookup: [String: PaletteActionDescriptor]
    ) -> CommandOption? {
        switch result.execution {
        case .action(let id):
            guard let action = actionLookup[id] else { return nil }
            return CommandOption(
                id: "search:action:\(id)",
                title: result.title,
                subtitle: result.subtitle,
                description: action.description,
                symbols: action.symbols,
                leadingIcon: action.leadingIcon ?? sourceIcon(for: result.source),
                leadingColor: action.leadingColor,
                badge: result.source.rawValue,
                emphasis: action.emphasis,
                action: action.execute
            )
        }
    }

    private static func sourceIcon(for source: TerminalCommandPaletteResultSource) -> String {
        switch source {
        case .action:
            return "command"
        }
    }

}
