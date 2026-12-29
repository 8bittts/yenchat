/// The keys that no pane takes, and the ones that menus show.
extension HostSettings {
    /// The key that a menu shows for an action, as `keybind` names it.
    public func shortcut(for action: String, _ scheme: ColorScheme) -> HostTrigger? {
        (try? BindingDeclaration.Action(Array(action.utf8)[...])).flatMap { resolved(scheme).shortcuts[$0.shown] }
    }

    /// The same for a `performable:` key, which the engine gives no menu. It suits an item that can not take the key
    /// from a pane, and never is a key that a person types text with.
    public func performableShortcut(for action: String, _ scheme: ColorScheme) -> HostTrigger? {
        guard let action = try? BindingDeclaration.Action(Array(action.utf8)[...]) else { return nil }
        return BindingMap(resolved(scheme).bindings.root).performableShortcut(action.shown).map { HostTrigger($0.trigger, name: $0.name) }
    }

    /// The keys that do anything but only this action, also the first ones of sequences.
    public func triggers(besides action: String, _ scheme: ColorScheme) -> [HostTrigger] {
        let action = (try? BindingDeclaration.Action(Array(action.utf8)[...]))?.shown
        return BindingMap(resolved(scheme).bindings.root).entries.compactMap { entry in
            if case .leaf(let leaf) = entry.node, leaf.actions == [action] { return nil }
            return HostTrigger(entry.trigger, name: entry.name)
        }
    }

    public func hasGlobalBindings(_ scheme: ColorScheme) -> Bool {
        resolved(scheme).bindings.root.entries.values.contains {
            if case .leaf(let leaf) = $0 { leaf.flags.contains(.global) } else { false }
        }
    }

    /// What the app does for a key that no pane took, or nil when the key is not one of its own (src/App.zig keyEvent).
    /// A key of another app is only for `global:`. Remapped modifiers belong to the panes.
    public func work(for key: HostKey, appIsActive: Bool, _ scheme: ColorScheme) -> [HostAction]? {
        guard case .leaf(let leaf) = key.input.binding(in: resolved(scheme).bindings.root.entries),
              leaf.flags.contains(.global) || appIsActive && leaf.actions.allSatisfy(\.isForApp) else { return nil }
        return leaf.actions.compactMap(\.sharedWork)
    }
}

extension BindingMap {
    /// The engine keeps a menu's key after a file removes it in another case, and after a `performable:` binding takes it.
    /// The menu would then still run the old action, so such a key is left out here.
    var hostShortcuts: [String: HostTrigger] {
        let live = shortcuts.filter { shortcut in
            entries.contains {
                guard case .leaf(let leaf) = $0.node else { return false }
                return $0.trigger == shortcut.trigger && leaf.actions == [shortcut.action]
            }
        }
        return Dictionary(uniqueKeysWithValues: live.map { ($0.action, HostTrigger($0.trigger, name: $0.name)) })
    }
}

extension HostTrigger {
    init(_ trigger: BindingTrigger) {
        self = switch trigger.key {
        case .physical(let key):
            .physical(keyCode: KeyMap.table.first { $0.value.rawValue == key }?.key ?? .max, mods: trigger.mods)
        case .folded(let scalar): .unicode(scalar, mods: trigger.mods)
        case .catchAll: .catchAll(mods: trigger.mods)
        }
    }

    /// With the character as the file spells it, which ends the engine's name of the key.
    init(_ trigger: BindingTrigger, name: String) {
        self.init(trigger)
        if case .unicode(_, let mods) = self, let scalar = Shown.text(name).unicodeScalars.last {
            self = .unicode(scalar.value, mods: mods)
        }
    }
}
