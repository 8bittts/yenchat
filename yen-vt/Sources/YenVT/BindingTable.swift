struct BindingTable: Sendable {
    enum ApplyError: Error, Equatable { case invalidFormat }

    struct Leaf: Sendable {
        let triggers: [BindingTrigger.Parsed]
        let flags: Set<BindingDeclaration.Flag>
        fileprivate(set) var actions: [BindingDeclaration.Action]

        /// False for `all:` and `global:`, whose actions belong to every pane.
        var isLocal: Bool { flags.isDisjoint(with: [.all, .global]) }
    }

    enum Entry: Sendable {
        case leader([BindingTrigger: Entry])
        case leaf(Leaf)
    }

    private var committed: [BindingTrigger: Entry] = [:]
    private var chainParent: Leaf?
    private var needsFlush = false
    /// What applied, in order. The engine lists its bindings by it.
    private(set) var log: [BindingDeclaration] = []

    var entries: [BindingTrigger: Entry] {
        guard needsFlush else { return committed }
        var snapshot = self
        snapshot.flush()
        return snapshot.committed
    }

    mutating func apply(_ declaration: BindingDeclaration) throws(ApplyError) {
        let action = declaration.action
        switch declaration.target {
        case .chain:
            guard chainParent != nil, action.name != "unbind" else { throw .invalidFormat }
            chainParent?.actions.append(action)
        case .triggers(let triggers):
            flush()
            if action.name == "unbind" {
                chainParent = nil
                replace(triggers, with: nil)
            } else {
                chainParent = Leaf(triggers: triggers, flags: declaration.flags, actions: [action])
            }
        }
        needsFlush = chainParent != nil
        log.append(declaration)
    }

    // A later file can continue the chain even after its leaf is installed.
    mutating func flush() {
        guard needsFlush, let leaf = chainParent else { return }
        replace(leaf.triggers, with: leaf)
        needsFlush = false
    }

    private mutating func replace(_ triggers: [BindingTrigger.Parsed], with leaf: Leaf?) {
        var path = triggers[...]
        var parents: [(siblings: [BindingTrigger: Entry], key: BindingTrigger)] = []
        var prune = false
        while let key = path.popFirst()?.trigger {
            if path.isEmpty {
                committed[key] = leaf.map(Entry.leaf)
                prune = committed.isEmpty
                break
            }

            let children: [BindingTrigger: Entry]
            if case .leader(let existing) = committed[key] {
                children = existing
            } else {
                // On unbind the pin restores a missing direct parent but retains earlier leaders.
                if leaf == nil && path.count == 1 { break }
                children = [:]
            }
            committed[key] = nil
            parents.append((committed, key))
            committed = children
        }

        while let (siblings, key) = parents.popLast() {
            let child = prune ? nil : Entry.leader(committed)
            committed = siblings
            committed[key] = child
            prune = prune && committed.isEmpty
        }
    }
}
