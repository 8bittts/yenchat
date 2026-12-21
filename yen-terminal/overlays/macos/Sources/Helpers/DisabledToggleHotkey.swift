#if os(macOS)
    import AppKit

    /// Shared Cmd+Shift+<key> "disabled feature" hotkey gating, used by the
    /// Scratchpad ("j") and TabSidebar ("b") controllers and the AppDelegate
    /// event monitor. When the feature is disabled these hotkeys overlap
    /// Ghostty/terminal bindings, so we consume-and-beep instead of falling
    /// through. The per-controller `isToggleHotkey` methods are thin wrappers
    /// over this.
    enum DisabledToggleHotkey {
        /// The lowercased key of a Cmd+Shift press, or nil for any other press.
        /// The app key monitor sees every key, so the characters are read only
        /// after the modifier test, and at most once.
        nonisolated static func pressedKey(
            modifierFlags: NSEvent.ModifierFlags,
            charactersIgnoringModifiers: () -> String?
        ) -> String? {
            let normalizedModifiers = modifierFlags.intersection(
                .deviceIndependentFlagsMask)
            guard normalizedModifiers == [.command, .shift] else { return nil }
            return charactersIgnoringModifiers()?.lowercased()
        }

        nonisolated static func isToggleHotkey(
            charactersIgnoringModifiers: String?,
            modifierFlags: NSEvent.ModifierFlags,
            key: String
        ) -> Bool {
            pressedKey(
                modifierFlags: modifierFlags,
                charactersIgnoringModifiers: { charactersIgnoringModifiers }
            ) == key
        }
    }
#endif
