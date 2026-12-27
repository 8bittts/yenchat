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
        _ leaf: BindingTable.Leaf, results: [Result], pending: Bool
    ) -> Self {
        var performed = false
        var closes = false
        var ignores = false
        var flushed = false
        for (action, result) in zip(leaf.actions, results) {
            if result == .performed { performed = true }
            switch action.name {
            case "close_surface", "close_window", "close_tab": closes = true
            case "ignore": ignores = true
            case "end_key_sequence" where result == .performed: flushed = true
            default: break
            }
        }

        // The pin checks the entire chain for close and ignore once any action succeeded.
        let effect: Effect
        if performed && closes { effect = .closed }
        else if performed && ignores { effect = .ignored }
        else if leaf.flags.contains(.unconsumed) || (!performed && leaf.flags.contains(.performable)) {
            effect = .proceed
        } else {
            effect = .consumed
        }

        // A performed end_key_sequence already flushed the prefix before final consumption.
        let prefix: Prefix
        if !pending { prefix = .none }
        else if flushed || effect == .proceed { prefix = .flush }
        else if effect == .closed { prefix = .none }
        else { prefix = .drop }
        return Self(effect, performed: performed, prefix: prefix)
    }
}
