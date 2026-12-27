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

    // The release comparison uses the physical event even for a text or catch-all hit.
    private struct ReleaseKey: Equatable, Sendable {
        let physical: BindingTrigger
        let unshifted: UInt32

        init(_ input: KeyInput) {
            physical = .physical(input.key, mods: input.bindingModifiers)
            unshifted = input.unshifted
        }
    }

    private static let maxActiveTables = 8
    private let bindings: ConfigurationBindings
    private let root: Entries
    private var tables: [ActiveTable] = []
    private var continuations: Entries?
    private var lastTrigger: ReleaseKey?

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
        let prior = lastTrigger
        self = Self(bindings)
        lastTrigger = prior
    }

    /// Preview a raw stroke without spending a one-shot table or changing the sequence.
    func lookup(_ event: KeyInput) -> BindingTable.Entry? {
        select(bindings.bindingInput(for: event)).entry
    }

    private func select(_ input: KeyInput) -> Selection {
        if let continuations { return (input.binding(in: continuations), false) }
        return firstMatch { input.binding(in: $0) }
    }

    private func firstMatch(_ match: (Entries) -> BindingTable.Entry?) -> Selection {
        for (depth, table) in tables.reversed().enumerated() {
            if let entry = match(table.entries) { return (entry, depth == 0 && table.once) }
        }
        return (match(root), false)
    }

    /// Selection only. Use resolve for the entire event stream when tracking consumed releases.
    mutating func advance(_ event: KeyInput) -> Step {
        let input = bindings.bindingInput(for: event)
        return commit(select(input), for: input)
    }

    /// Apply one ordered report per action from lookup. Invalid reports leave the cursor untouched.
    mutating func resolve(
        _ event: KeyInput, results: [BindingResolution.Result] = []
    ) throws(BindingResolution.Error) -> BindingResolution {
        let input = bindings.bindingInput(for: event)
        let selection = select(input)
        if case .leaf(let leaf) = selection.entry {
            guard !leaf.flags.contains(.all), !leaf.flags.contains(.global) else { throw .nonlocalBinding }
            guard results.count == leaf.actions.count else { throw .resultCount }
        } else if !results.isEmpty {
            throw .resultCount
        }

        let pending = isActive
        switch commit(selection, for: input) {
        case .unbound:
            let suppressed = input.action == .release && lastTrigger == ReleaseKey(input)
            return .init(suppressed ? .consumed : .proceed)
        case .prefix: return .init(.consumed, prefix: .extend)
        case .invalid(.flush): return .init(.proceed, prefix: .flush)
        case .invalid(.drop): return .init(.ignored, prefix: .drop)
        case .match(let leaf):
            let resolution = BindingResolution.finish(leaf, results: results, pending: pending)
            if resolution.effect == .consumed { lastTrigger = ReleaseKey(input) }
            return resolution
        }
    }

    private mutating func commit(_ selection: Selection, for event: KeyInput) -> Step {
        // A top-table hit spends the one-shot even for a leader or catch-all.
        if selection.pop { tables.removeLast() }
        switch selection.entry {
        case .leader(let children):
            continuations = children
            return .prefix
        case .leaf(let leaf):
            lastTrigger = nil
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
