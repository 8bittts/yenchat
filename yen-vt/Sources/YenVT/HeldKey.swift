import GhosttyVt

/// The last key the program was told is down, so that losing focus can release it (Surface.zig, focusCallback).
struct HeldKey {
    private var last: KeyInput?

    mutating func track(_ key: KeyInput) {
        var key = key
        key.text = ""
        if key.action == .release {
            guard let last else { return }
            if last.key == key.key { key.key = GHOSTTY_KEY_UNIDENTIFIED }
        }
        last = key.key == GHOSTTY_KEY_UNIDENTIFIED && key.mods == 0 ? nil : key
    }

    /// The key, then both sides of each modifier it was held with: the event does not say which side is down.
    mutating func releases() -> [KeyInput] {
        guard var key = last else { return [] }
        last = nil
        key.action = .release
        let held = key.key
        var releases = held == GHOSTTY_KEY_UNIDENTIFIED ? [] : [key]
        for (mod, sides) in Self.modifiers where key.mods & mod != 0 {
            key.mods &= ~mod
            for side in sides where side != held {
                key.key = side
                releases.append(key)
            }
        }
        return releases
    }

    private static let modifiers: [(UInt16, [GhosttyKey])] = [
        (UInt16(GHOSTTY_MODS_SHIFT), [GHOSTTY_KEY_SHIFT_RIGHT, GHOSTTY_KEY_SHIFT_LEFT]),
        (UInt16(GHOSTTY_MODS_CTRL), [GHOSTTY_KEY_CONTROL_RIGHT, GHOSTTY_KEY_CONTROL_LEFT]),
        (UInt16(GHOSTTY_MODS_ALT), [GHOSTTY_KEY_ALT_RIGHT, GHOSTTY_KEY_ALT_LEFT]),
        (UInt16(GHOSTTY_MODS_SUPER), [GHOSTTY_KEY_META_RIGHT, GHOSTTY_KEY_META_LEFT])
    ]
}
