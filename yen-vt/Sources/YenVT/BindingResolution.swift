/// Binding-stage effects only. Proceed leaves further processing to the caller.
struct BindingResolution: Equatable, Sendable {
    enum Effect: Sendable { case proceed, consumed, ignored, closed }
    enum Prefix: Sendable { case none, extend, flush, drop }
    enum Result: Sendable { case performed, unavailable, failed }
    enum Error: Swift.Error, Equatable { case resultCount, nonlocalBinding }

    let effect: Effect
    let performed: Bool?
    let prefix: Prefix

    init(_ effect: Effect, performed: Bool? = nil, prefix: Prefix = .none) {
        self.effect = effect
        self.performed = performed
        self.prefix = prefix
    }

    static func finish(
        _ leaf: BindingTable.Leaf, performed: Bool, prefixState: Prefix
    ) -> Self {
        var closes = false
        var ignores = false
        for action in leaf.actions {
            switch action.name {
            case "close_surface", "close_window", "close_tab": closes = true
            case "ignore": ignores = true
            default: break
            }
        }

        // The pin checks the entire chain for close and ignore once any action succeeded.
        let effect: Effect
        if performed && closes { effect = .closed }
        else if performed && ignores { effect = .ignored }
        else if (leaf.flags.contains(.unconsumed) && leaf.isLocal) || (!performed && leaf.flags.contains(.performable)) {
            effect = .proceed
        } else {
            effect = .consumed
        }

        // Only a still-queued prefix follows the final effect of the chain.
        let prefix: Prefix
        if prefixState != .extend { prefix = prefixState }
        else if effect == .proceed { prefix = .flush }
        else if effect == .closed { prefix = .none }
        else { prefix = .drop }
        return Self(effect, performed: performed, prefix: prefix)
    }
}
