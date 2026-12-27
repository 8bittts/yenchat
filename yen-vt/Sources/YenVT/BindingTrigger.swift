import GhosttyVt

/// Lookup identity for one binding set. Keep the original spelling separately for display.
struct BindingTrigger: Hashable, Sendable {
    enum Key: Hashable, Sendable {
        case physical(UInt32)
        case folded(UInt32)
        case catchAll
    }

    let key: Key
    let mods: UInt16

    static func physical(_ key: GhosttyKey, mods: UInt16) -> Self {
        Self(key: .physical(key.rawValue), mods: mods)
    }

    static func unicode(_ scalar: Unicode.Scalar, mods: UInt16) -> Self {
        Self(key: .folded(BindingFold.representative(scalar)), mods: mods)
    }

    static func catchAll(mods: UInt16) -> Self {
        Self(key: .catchAll, mods: mods)
    }

    var physicalKey: UInt32? {
        guard case .physical(let key) = key else { return nil }
        return key
    }
}

extension KeyInput {
    var bindingModifiers: UInt16 {
        mods & UInt16(GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_CTRL | GHOSTTY_MODS_ALT | GHOSTTY_MODS_SUPER)
    }

    /// Select an entry before checking its action's availability. Release consumption belongs to the caller.
    func binding<Entry>(in table: [BindingTrigger: Entry]) -> Entry? {
        match(in: table)?.value
    }

    func match<Entry>(in table: [BindingTrigger: Entry]) -> (key: BindingTrigger, value: Entry)? {
        guard action != .release else { return nil }
        let held = bindingModifiers
        func hit(_ trigger: BindingTrigger) -> (key: BindingTrigger, value: Entry)? {
            table[trigger].map { (trigger, $0) }
        }
        if let hit = hit(.physical(key, mods: held)) { return hit }

        var scalars = text.unicodeScalars.makeIterator()
        if let scalar = scalars.next(), scalars.next() == nil,
           let hit = hit(.unicode(scalar, mods: held)) { return hit }
        if unshifted != 0, let base = Unicode.Scalar(unshifted),
           let hit = hit(.unicode(base, mods: held)) { return hit }
        if let hit = hit(.catchAll(mods: held)) { return hit }
        return held == 0 ? nil : hit(.catchAll(mods: 0))
    }
}
