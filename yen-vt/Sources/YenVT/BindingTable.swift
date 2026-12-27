struct BindingTable: Sendable {
    enum ApplyError: Error, Equatable { case invalidFormat }

    struct Leaf: Sendable {
        let triggers: [BindingTrigger.Parsed]
        let flags: Set<BindingDeclaration.Flag>
        fileprivate(set) var actions: [BindingDeclaration.Action]
    }

    enum Entry: Sendable {
        case leader([BindingTrigger: Entry])
        case leaf(Leaf)
    }

    private var committed: [BindingTrigger: Entry] = [:]
    private var pending: Leaf?

    var entries: [BindingTrigger: Entry] {
        guard pending != nil else { return committed }
        var snapshot = self
        snapshot.flush()
        return snapshot.committed
    }

    mutating func apply(_ declaration: BindingDeclaration) throws(ApplyError) {
        let action = declaration.action
        switch declaration.target {
        case .chain:
            guard pending != nil, action.name != "unbind" else { throw .invalidFormat }
            pending?.actions.append(action)
        case .triggers(let triggers):
            flush()
            if action.name == "unbind" {
                replace(triggers, with: nil)
            } else {
                pending = Leaf(triggers: triggers, flags: declaration.flags, actions: [action])
            }
        }
    }

    // A chain can span many lines. Install it once to avoid copying its prefix on every append.
    private mutating func flush() {
        guard let leaf = pending else { return }
        replace(leaf.triggers, with: leaf)
        pending = nil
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
