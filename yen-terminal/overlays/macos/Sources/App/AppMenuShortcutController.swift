import AppKit

/// `@MainActor` because upstream Ghostty 9886f481 made `Config.keyboardShortcut(for:)`
/// main-actor-isolated: physical menu shortcuts are now translated through the live
/// keyboard layout, which is main-thread state. This controller mutates `NSMenuItem`
/// anyway, so main-actor isolation is where it already belonged.
@MainActor
final class AppMenuShortcutController {
    private var menuItemsByShortcut: [MenuShortcutKey: Weak<NSMenuItem>] = [:]
    /// The modifier sets of every key indexed since the last sync, a superset of the live keys.
    private var indexedModifierMasks: Set<UInt> = []

    func sync(config: YEN.Config, items: KeyValuePairs<String, NSMenuItem?>, settingsItem: NSMenuItem?) {
        menuItemsByShortcut.removeAll(keepingCapacity: true)
        indexedModifierMasks.removeAll(keepingCapacity: true)

        for (action, item) in items {
            syncMenuShortcut(config, action: action, menuItem: item)
        }
        indexReservedSettingsShortcut(settingsItem)
        clearConflictingBuiltInShortcuts(in: NSApp.mainMenu)
    }

    func matchedYENMenuItem(for event: NSEvent) -> NSMenuItem? {
        guard Self.mayMatchIndexedShortcut(
            modifierFlags: event.modifierFlags,
            indexedModifierMasks: indexedModifierMasks
        ) else {
            return nil
        }

        guard let key = MenuShortcutKey(event: event) else {
            return nil
        }

        guard let weakItem = menuItemsByShortcut[key] else {
            return nil
        }

        guard let item = weakItem.value else {
            menuItemsByShortcut.removeValue(forKey: key)
            return nil
        }

        guard let parentMenu = item.menu else {
            return nil
        }

        parentMenu.update()
        guard item.isEnabled else {
            return nil
        }

        guard parentMenu.index(of: item) >= 0 else {
            return nil
        }

        return item
    }

    /// A key built from an event carries the event's shortcut modifiers, plus Shift
    /// for an uppercase letter, so its modifier set is one of these two.
    nonisolated static func mayMatchIndexedShortcut(
        modifierFlags: NSEvent.ModifierFlags,
        indexedModifierMasks: Set<UInt>
    ) -> Bool {
        let modifiers = modifierFlags.intersection(MenuShortcutKey.shortcutModifiers)
        return indexedModifierMasks.contains(modifiers.rawValue) ||
            indexedModifierMasks.contains(modifiers.union(.shift).rawValue)
    }

    /// `nonisolated` because this is a pure predicate over its arguments. It touches
    /// no main-actor state, so it should not inherit the type's isolation and force
    /// every caller — including the test suites — onto the main actor.
    nonisolated static func isReservedSettingsShortcut(
        keyEquivalent: String,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        keyEquivalent.lowercased() == "," &&
            modifiers.intersection([.shift, .control, .option, .command]) == [.command]
    }

    private func syncMenuShortcut(_ config: YEN.Config, action: String, menuItem: NSMenuItem?) {
        guard let menu = menuItem else { return }

        let ownShortcut = config.keyboardShortcut(for: action)
        #if YEN_VT_DEBUG
        let shortcut = config.menuShortcut(for: action)
        #else
        let shortcut = ownShortcut
        #endif
        guard let shortcut else {
            menu.keyEquivalent = ""
            menu.keyEquivalentModifierMask = []
            return
        }

        let keyEquivalent = shortcut.key.character.description
        let modifierMask = NSEvent.ModifierFlags(swiftUIFlags: shortcut.modifiers)
        guard !Self.isReservedSettingsShortcut(
            keyEquivalent: keyEquivalent,
            modifiers: modifierMask
        ) else {
            menu.keyEquivalent = ""
            menu.keyEquivalentModifierMask = []
            return
        }

        menu.keyEquivalent = keyEquivalent
        menu.keyEquivalentModifierMask = modifierMask
        // A pane looks here for the item of its key, and it performs a `performable:` key itself.
        guard ownShortcut != nil else { return }
        index(menu, keyEquivalent: keyEquivalent, modifiers: modifierMask)
    }

    private func indexReservedSettingsShortcut(_ menu: NSMenuItem?) {
        guard let menu else { return }
        index(menu, keyEquivalent: menu.keyEquivalent, modifiers: menu.keyEquivalentModifierMask)
    }

    private func index(_ menu: NSMenuItem, keyEquivalent: String, modifiers: NSEvent.ModifierFlags) {
        guard let key = MenuShortcutKey(
            keyEquivalent: keyEquivalent,
            modifiers: modifiers
        ) else {
            return
        }

        menuItemsByShortcut[key] = .init(menu)
        indexedModifierMasks.insert(key.modifiersRawValue)

        // A shifted top-row symbol like "+" is produced with Shift on US/ANSI
        // layouts but is a dedicated key on others (e.g. German). The engine records
        // such bindings without Shift (see increase_font_size in Config.zig), so the
        // incoming event for "Cmd +" carries Shift while the indexed key does not.
        // Index the Shift-toggled variant too so both Cmd+= and Cmd+Shift+= resolve
        // to the same menu item.
        if MenuShortcutKey.isShiftOptionalSymbol(key.keyEquivalent),
           let altKey = MenuShortcutKey(
               keyEquivalent: key.keyEquivalent,
               modifiers: key.modifierFlags.symmetricDifference(.shift)
           ),
           menuItemsByShortcut[altKey] == nil {
            menuItemsByShortcut[altKey] = .init(menu)
            indexedModifierMasks.insert(altKey.modifiersRawValue)
        }
    }

    private func clearConflictingBuiltInShortcuts(in menu: NSMenu?) {
        guard let menu else { return }

        for item in menu.items {
            clearShortcutIfConflicting(item)
            clearConflictingBuiltInShortcuts(in: item.submenu)
        }
    }

    private func clearShortcutIfConflicting(_ item: NSMenuItem) {
        guard let key = MenuShortcutKey(item) else { return }
        guard let ownedItem = menuItemsByShortcut[key]?.value else { return }
        guard ownedItem !== item else { return }

        item.keyEquivalent = ""
        item.keyEquivalentModifierMask = []
    }
}

extension AppMenuShortcutController {
    struct MenuShortcutKey: Hashable {
        static let shortcutModifiers: NSEvent.ModifierFlags = [.shift, .control, .option, .command]

        /// Symbols that are produced with Shift on US/ANSI keyboards but may be a
        /// dedicated (Shift-free) key on other layouts. For these the Shift modifier
        /// is ambiguous, so a binding to one of them should match the keypress with or
        /// without Shift. These have no upper/lower case distinction, so the existing
        /// uppercase-letter Shift handling does not cover them.
        private static let shiftOptionalSymbols: Set<String> = [
            "+", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")",
            "_", "{", "}", "|", ":", "\"", "<", ">", "?", "~"
        ]

        static func isShiftOptionalSymbol(_ keyEquivalent: String) -> Bool {
            shiftOptionalSymbols.contains(keyEquivalent)
        }

        let keyEquivalent: String
        let modifiersRawValue: UInt

        var modifierFlags: NSEvent.ModifierFlags {
            NSEvent.ModifierFlags(rawValue: modifiersRawValue)
        }

        init?(keyEquivalent: String, modifiers: NSEvent.ModifierFlags) {
            let normalized = keyEquivalent.lowercased()
            guard !normalized.isEmpty else { return nil }
            var mods = modifiers.intersection(Self.shortcutModifiers)
            if
                keyEquivalent.lowercased() != keyEquivalent.uppercased(),
                normalized.uppercased() == keyEquivalent {
                mods.insert(.shift)
            }

            self.keyEquivalent = normalized
            self.modifiersRawValue = mods.rawValue
        }

        init?(event: NSEvent) {
            guard let keyEquivalent = event.charactersIgnoringModifiers else { return nil }
            self.init(keyEquivalent: keyEquivalent, modifiers: event.modifierFlags)
        }

        init?(_ menuItem: NSMenuItem) {
            self.init(
                keyEquivalent: menuItem.keyEquivalent,
                modifiers: menuItem.keyEquivalentModifierMask
            )
        }
    }
}
