import ApplicationServices

/// What Settings > Shortcuts shows for shortcuts that work while another app is
/// active: the Quick Terminal toggle and the Accessibility row under it. Pure,
/// so a render never asks macOS.
struct GlobalShortcutSettingsState: Equatable {
    static let quickTerminalAction = "toggle_quick_terminal"

    let quickTerminalOpensFromAnyApp: Bool
    let showsAccessibilityRow: Bool

    /// `entries` is the shortcut list, with the user's `global:` lines read into
    /// `isGlobal`; `configHasGlobalKeybinds` is the engine's answer for the loaded
    /// config, which also counts lines the list does not show.
    static func make(
        entries: [KeybindEntry],
        configHasGlobalKeybinds: Bool,
        isAccessibilityTrusted: Bool
    ) -> Self {
        let quickTerminalIsGlobal = entries.contains {
            $0.action == quickTerminalAction && $0.isEditable && $0.isGlobal
        }
        let hasGlobalKeybinds = configHasGlobalKeybinds || entries.contains { $0.isEditable && $0.isGlobal }
        return Self(
            quickTerminalOpensFromAnyApp: quickTerminalIsGlobal,
            showsAccessibilityRow: hasGlobalKeybinds && !isAccessibilityTrusted
        )
    }
}

/// The engine and macOS state behind the Accessibility row. Settings reads it
/// only in an explicit refresh.
struct GlobalShortcutAccess: Equatable {
    var configHasGlobalKeybinds = false
    /// True until the first read, so the row never shows before macOS answers.
    var isAccessibilityTrusted = true

    @MainActor
    static func live() -> Self {
        Self(
            configHasGlobalKeybinds: AppDelegate.shared?.configHasGlobalKeybinds ?? false,
            isAccessibilityTrusted: AXIsProcessTrusted()
        )
    }
}
