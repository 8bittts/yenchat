#if os(macOS)
    import AppKit

    /// Shared Cmd+Shift+<key> "disabled feature" hotkey gating, used by the
    /// Scratchpad ("j") and TabSidebar ("b") controllers and the AppDelegate
    /// event monitor. When the feature is disabled these hotkeys overlap
    /// Ghostty/terminal bindings, so we consume-and-beep instead of falling
    /// through. The per-controller `isToggleHotkey` methods are thin wrappers
    /// over this.
    enum DisabledToggleHotkey {
        nonisolated static func isToggleHotkey(
            charactersIgnoringModifiers: String?,
            modifierFlags: NSEvent.ModifierFlags,
            key: String
        ) -> Bool {
            let normalizedModifiers = modifierFlags.intersection(
                .deviceIndependentFlagsMask)
            guard normalizedModifiers == [.command, .shift] else { return false }
            guard let pressed = charactersIgnoringModifiers?.lowercased() else {
                return false
            }
            return pressed == key
        }
    }
#endif
