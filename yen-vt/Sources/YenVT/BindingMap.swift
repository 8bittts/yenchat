import GhosttyVt

/// The bindings of one set as the engine keeps them (input/Binding.zig Set). Its maps move the last entry into
/// the place of a removed one, and that order decides what a list shows and which key a menu gets.
struct BindingMap: Sendable {
    struct Leaf: Sendable {
        let flags: Set<BindingDeclaration.Flag>
        var actions: [String]
    }

    enum Node: Sendable { case leader(BindingMap), leaf(Leaf) }
    typealias Entry = (trigger: BindingTrigger, name: String, node: Node)

    private(set) var entries: [Entry] = []
    /// The key that a menu shows for an action: the last one without a chain, a sequence or `performable:`.
    private(set) var shortcuts: [(action: String, trigger: BindingTrigger, name: String)] = []

    init(entries: [Entry] = []) { self.entries = entries }

    init(_ table: BindingTable) {
        var last: [BindingTrigger.Parsed] = []
        for declaration in table.log {
            let action = declaration.action
            switch declaration.target {
            case .chain: chain(last[...], action.shown)
            case .triggers(let path):
                last = path
                let leaf = Leaf(flags: declaration.flags, actions: [action.shown])
                _ = apply(path[...], action.name == "unbind" ? nil : leaf)
            }
        }
    }

    /// The last `performable:` key of an action that no typing makes.
    func performableShortcut(_ action: String) -> Entry? {
        entries.last { entry in
            guard case .leaf(let leaf) = entry.node, leaf.actions == [action], leaf.flags.contains(.performable) else { return false }
            return entry.trigger.mods & UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_SUPER) != 0
        }
    }

    private func index(_ trigger: BindingTrigger) -> Int? { entries.firstIndex { $0.trigger == trigger } }

    private mutating func remove(_ step: BindingTrigger.Parsed) {
        guard let index = index(step.trigger) else { return }
        let node = entries[index].node
        entries.swapAt(index, entries.count - 1)
        entries.removeLast()
        if case .leaf(let leaf) = node, leaf.actions.count == 1 {
            restoreShortcut(leaf.actions[0], without: step.trigger.name(step.spelling))
        }
    }

    private mutating func put(_ step: BindingTrigger.Parsed, _ node: Node) {
        if let index = index(step.trigger) {
            entries[index].node = node
        } else {
            entries.append((step.trigger, step.trigger.name(step.spelling), node))
        }
    }

    private mutating func put(_ step: BindingTrigger.Parsed, _ leaf: Leaf) {
        if !leaf.flags.contains(.performable) {
            if let index = index(step.trigger), case .leaf(let old) = entries[index].node, old.actions.count == 1,
               let stale = shortcuts.firstIndex(where: { $0.trigger == step.trigger }) { removeShortcut(stale) }
            let shortcut = (leaf.actions[0], step.trigger, step.trigger.name(step.spelling))
            if let index = shortcuts.firstIndex(where: { $0.action == leaf.actions[0] }) {
                shortcuts[index] = shortcut
            } else {
                shortcuts.append(shortcut)
            }
        }
        put(step, .leaf(Leaf(flags: leaf.flags, actions: [leaf.actions[0]])))
        for action in leaf.actions.dropFirst() { chain([step], action) }
    }

    private mutating func removeShortcut(_ index: Int) {
        shortcuts.swapAt(index, shortcuts.count - 1)
        shortcuts.removeLast()
    }

    /// Another key of the action takes the place of one that is gone, also a `performable:` one.
    private mutating func restoreShortcut(_ action: String, without name: String) {
        guard let index = shortcuts.firstIndex(where: { $0.action == action }), shortcuts[index].name == name else { return }
        for entry in entries {
            guard case .leaf(let leaf) = entry.node, leaf.actions == [action] else { continue }
            return shortcuts[index] = (action, entry.trigger, entry.name)
        }
        removeShortcut(index)
    }

    /// Puts the leaf, or removes the binding without one. True when the leader above is now empty.
    private mutating func apply(_ path: ArraySlice<BindingTrigger.Parsed>, _ leaf: Leaf?) -> Bool {
        guard let step = path.first else { return false }
        if path.count == 1 {
            if let leaf { put(step, leaf) } else { remove(step) }
            return leaf == nil && entries.isEmpty
        }
        let old = index(step.trigger).map { entries[$0].node }
        if case .leader(var map) = old {
            let emptied = map.apply(path.dropFirst(), leaf)
            put(step, .leader(map))
            guard emptied else { return false }
            remove(step)
            return entries.isEmpty
        }
        remove(step)
        var map = BindingMap()
        _ = map.apply(path.dropFirst(), leaf)
        // Without a leader an unbound sequence of two keys gives the first key its action again, at the end.
        guard leaf == nil && path.count == 2 else {
            put(step, .leader(map))
            return false
        }
        if case .leaf(let leaf) = old { put(step, leaf) }
        return false
    }

    private mutating func chain(_ path: ArraySlice<BindingTrigger.Parsed>, _ action: String) {
        guard let step = path.first, let index = index(step.trigger) else { return }
        switch entries[index].node {
        case .leaf(var leaf):
            leaf.actions.append(action)
            entries[index].node = .leaf(leaf)
            if leaf.actions.count == 2 { restoreShortcut(leaf.actions[0], without: entries[index].name) }
        case .leader(var map):
            map.chain(path.dropFirst(), action)
            entries[index].node = .leader(map)
        }
    }
}
