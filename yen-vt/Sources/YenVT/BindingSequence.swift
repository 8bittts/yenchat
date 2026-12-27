import GhosttyVt

/// One foreground surface's key tables and pending sequence.
struct BindingSequence: Sendable {
    /// A miss either flushes the pending prefix and lets the stroke through, or drops both.
    enum Invalid: Sendable { case flush, drop }

    enum Step: Sendable {
        case unbound, prefix, match(BindingTable.Leaf), invalid(Invalid)
    }

    private typealias Entries = [BindingTrigger: BindingTable.Entry]
    private typealias Selection = (entry: BindingTable.Entry?, pop: Bool)

    private struct ActiveTable: Sendable {
        let name: [UInt8]
        let entries: Entries
        let once: Bool
    }

    private static let maxActiveTables = 8
    private let bindings: ConfigurationBindings
    private let root: Entries
    private var tables: [ActiveTable] = []
    private var continuations: Entries?

    /// Supply persistent tables in activation order, outermost first.
    init(_ bindings: ConfigurationBindings, activeTables: [[UInt8]] = []) {
        self.bindings = bindings
        root = bindings.root.entries
        for name in activeTables { _ = activateTable(name) }
    }

    /// Only a pending prefix counts as an active sequence.
    var isActive: Bool { continuations != nil }

    mutating func activateTable(_ name: [UInt8], once: Bool = false) -> Bool {
        guard tables.count < Self.maxActiveTables, tables.last?.name != name,
              let table = bindings.table(named: name) else { return false }
        tables.append(ActiveTable(name: name, entries: table.entries, once: once))
        return true
    }

    mutating func deactivateTable() -> Bool {
        tables.popLast() != nil
    }

    mutating func deactivateAllTables() -> Bool {
        guard !tables.isEmpty else { return false }
        tables.removeAll()
        return true
    }

    mutating func reload(_ bindings: ConfigurationBindings) {
        self = Self(bindings)
    }

    /// Preview a raw stroke without spending a one-shot table or changing the sequence.
    func lookup(_ event: KeyInput) -> BindingTable.Entry? {
        select(event).entry
    }

    private func select(_ event: KeyInput) -> Selection {
        let input = bindings.bindingInput(for: event)
        if let continuations { return (input.binding(in: continuations), false) }
        return firstMatch { input.binding(in: $0) }
    }

    private func firstMatch(_ match: (Entries) -> BindingTable.Entry?) -> Selection {
        for (depth, table) in tables.reversed().enumerated() {
            if let entry = match(table.entries) { return (entry, depth == 0 && table.once) }
        }
        return (match(root), false)
    }

    mutating func advance(_ event: KeyInput) -> Step {
        let selection = select(event)
        // A top-table hit spends the one-shot even for a leader or catch-all.
        if selection.pop { tables.removeLast() }
        switch selection.entry {
        case .leader(let children):
            continuations = children
            return .prefix
        case .leaf(let leaf):
            cancel()
            return .match(leaf)
        case nil:
            guard isActive, event.action != .release, !isModifier(event.key) else { return .unbound }
            cancel()
            return .invalid(invalidContinuation)
        }
    }

    mutating func cancel() {
        continuations = nil
    }

    // Only the first unmodified catch-all outside the sequence controls a miss.
    private var invalidContinuation: Invalid {
        let selection = firstMatch { $0[.catchAll(mods: 0)] }
        guard case .leaf(let leaf) = selection.entry else { return .flush }
        return leaf.actions.contains { $0.name == "ignore" } ? .drop : .flush
    }

    private func isModifier(_ key: GhosttyKey) -> Bool {
        switch key {
        case GHOSTTY_KEY_SHIFT_LEFT, GHOSTTY_KEY_SHIFT_RIGHT,
             GHOSTTY_KEY_CONTROL_LEFT, GHOSTTY_KEY_CONTROL_RIGHT,
             GHOSTTY_KEY_ALT_LEFT, GHOSTTY_KEY_ALT_RIGHT,
             GHOSTTY_KEY_META_LEFT, GHOSTTY_KEY_META_RIGHT: true
        default: false
        }
    }
}
