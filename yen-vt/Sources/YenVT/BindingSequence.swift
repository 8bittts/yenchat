import GhosttyVt

/// One foreground surface's key tables and pending sequence.
struct BindingSequence: Sendable {
    /// A miss either flushes the pending prefix and lets the stroke through, or drops both.
    enum Invalid: Sendable { case flush, drop }

    enum Step: Sendable {
        case unbound, prefix, match(BindingTable.Leaf), invalid(Invalid)
    }

    private typealias Entries = [BindingTrigger: BindingTable.Entry]
    private typealias Hit = (key: BindingTrigger, value: BindingTable.Entry)
    private typealias Selection = (hit: Hit?, pop: Bool)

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
    /// The last stroke of the pending sequence, as its binding names it.
    private(set) var leader: BindingTrigger?

    // A leaf clears lookup before its actions run. Its encoded leaders stay queued until drained.
    private var hasQueuedPrefix = false
    private var actionPrefix: BindingResolution.Prefix?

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

    /// Drop the host's queued bytes when installing the replacement, even during dispatch.
    mutating func reload(_ bindings: ConfigurationBindings) {
        endPrefix(.drop)
        let prior = lastTrigger
        let prefix = actionPrefix
        self = Self(bindings)
        lastTrigger = prior
        actionPrefix = prefix
    }

    /// Preview a raw stroke without spending a one-shot table or changing the sequence.
    func lookup(_ event: KeyInput) -> BindingTable.Entry? {
        select(bindings.bindingInput(for: event)).hit?.value
    }

    /// The stroke with the configured modifier remaps, as its binding and its program see it.
    func remapped(_ event: KeyInput) -> KeyInput { bindings.bindingInput(for: event) }

    /// Whether this stroke leaves a one-shot table.
    func spendsTable(_ event: KeyInput) -> Bool {
        select(bindings.bindingInput(for: event)).pop
    }

    private func select(_ input: KeyInput) -> Selection {
        if let continuations { return (input.match(in: continuations), false) }
        return firstMatch { input.match(in: $0) }
    }

    private func firstMatch(_ match: (Entries) -> Hit?) -> Selection {
        for (depth, table) in tables.reversed().enumerated() {
            if let hit = match(table.entries) { return (hit, depth == 0 && table.once) }
        }
        return (match(root), false)
    }

    /// Selection only. Use dispatch or resolve for the full stream to track consumed releases.
    mutating func advance(_ event: KeyInput) -> Step {
        let input = bindings.bindingInput(for: event)
        let step = commit(select(input), for: input)
        if case .match = step { cancel() }
        return step
    }

    /// For precomputed reports, the cursor must stay unchanged between lookup and resolution.
    mutating func resolve(
        _ event: KeyInput, results: [BindingResolution.Result] = []
    ) throws(BindingResolution.Error) -> BindingResolution {
        try process(event, reportCount: results.count, everywhere: nil) { index, _, _ in results[index] }
    }

    /// Run local actions in order after committing the selection. Reenter through the supplied cursor.
    /// Flush queued bytes before returning .performed for end_key_sequence.
    /// Apply the final disposition only to bytes still queued.
    /// `everywhere` runs the actions of `all:` and `global:` bindings, which always count as performed.
    mutating func dispatch(
        _ event: KeyInput,
        everywhere: ((BindingDeclaration.Action, inout Self) -> Void)? = nil,
        perform: (BindingDeclaration.Action, inout Self) -> BindingResolution.Result
    ) throws(BindingResolution.Error) -> BindingResolution {
        try process(event, reportCount: nil, everywhere: everywhere) { _, action, cursor in perform(action, &cursor) }
    }

    private mutating func process(
        _ event: KeyInput, reportCount: Int?,
        everywhere: ((BindingDeclaration.Action, inout Self) -> Void)?,
        report: (Int, BindingDeclaration.Action, inout Self) -> BindingResolution.Result
    ) throws(BindingResolution.Error) -> BindingResolution {
        let input = bindings.bindingInput(for: event)
        let selection = select(input)
        if case .leaf(let leaf) = selection.hit?.value {
            guard leaf.isLocal || everywhere != nil else { throw .nonlocalBinding }
            if let reportCount, reportCount != leaf.actions.count { throw .resultCount }
        } else if let reportCount, reportCount != 0 {
            throw .resultCount
        }

        switch commit(selection, for: input) {
        case .unbound:
            let suppressed = input.action == .release && lastTrigger == ReleaseKey(input)
            return .init(suppressed ? .consumed : .proceed)
        case .prefix: return .init(.consumed, prefix: .extend)
        case .invalid(.flush): return .init(.proceed, prefix: .flush)
        case .invalid(.drop): return .init(.ignored, prefix: .drop)
        case .match(let leaf):
            let outer = actionPrefix
            actionPrefix = .some(.none)
            var performed = false
            for (index, action) in leaf.actions.enumerated() {
                if !leaf.isLocal {
                    everywhere?(action, &self)
                    performed = true
                    continue
                }
                guard report(index, action, &self) == .performed else { continue }
                performed = true
                if action.name == "end_key_sequence" { endPrefix(.flush) }
            }

            // A new leader takes precedence over an earlier flush or drop.
            let prefix: BindingResolution.Prefix = hasQueuedPrefix ? .extend : (actionPrefix ?? .none)
            let resolution = BindingResolution.finish(leaf, performed: performed, prefixState: prefix)
            actionPrefix = outer
            if resolution.effect != .closed { cancel() }
            if resolution.effect == .consumed { lastTrigger = ReleaseKey(input) }

            return resolution
        }
    }

    private mutating func commit(_ selection: Selection, for event: KeyInput) -> Step {
        // A top-table hit spends the one-shot even for a leader or catch-all.
        if selection.pop { tables.removeLast() }
        switch selection.hit?.value {
        case .leader(let children):
            continuations = children
            leader = selection.hit?.key
            hasQueuedPrefix = true
            return .prefix
        case .leaf(let leaf):
            lastTrigger = nil
            continuations = nil
            return .match(leaf)
        case nil:
            guard isActive, event.action != .release, !KeyMap.isModifier(event.key) else { return .unbound }
            let invalid = invalidContinuation
            // The miss returns its own disposition before an enclosing action finishes.
            if actionPrefix != nil { actionPrefix = .some(.none) }
            cancel()
            return .invalid(invalid)
        }
    }

    private mutating func endPrefix(_ disposition: BindingResolution.Prefix) {
        if actionPrefix != nil && hasQueuedPrefix { actionPrefix = disposition }
        cancel()
    }

    mutating func cancel() {
        continuations = nil
        hasQueuedPrefix = false
    }

    // Only the first unmodified catch-all outside the sequence controls a miss.
    private var invalidContinuation: Invalid {
        let trigger = BindingTrigger.catchAll(mods: 0)
        let selection = firstMatch { entries in entries[trigger].map { (trigger, $0) } }
        guard case .leaf(let leaf) = selection.hit?.value else { return .flush }
        return leaf.actions.contains { $0.name == "ignore" } ? .drop : .flush
    }
}
