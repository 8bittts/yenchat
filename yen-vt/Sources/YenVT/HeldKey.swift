import GhosttyVt

/// Keys held by the program when the pane loses focus.
struct HeldKey {
    private var down: [KeyInput] = []
    private var mods: UInt16 = 0

    mutating func track(_ key: KeyInput) {
        if key.action == .release && down.isEmpty && mods == 0 { return }
        mods = key.mods
        guard key.key != GHOSTTY_KEY_UNIDENTIFIED, !KeyMap.isModifier(key.key) else { return }
        if key.action == .release {
            down.removeAll { $0.key == key.key }
        } else if !down.contains(where: { $0.key == key.key }) {
            var held = key
            held.text = ""
            down.append(held)
        }
    }

    /// Release ordinary keys first. The modifier mask does not say which side is down.
    mutating func releases() -> [KeyInput] {
        var releases = down
        down = []
        for i in releases.indices {
            releases[i].action = .release
            releases[i].mods = mods
        }
        for (mod, sides) in Self.modifiers where mods & mod != 0 {
            mods &= ~mod
            for side in sides {
                releases.append(KeyInput(key: side, action: .release, mods: mods))
            }
        }
        mods = 0
        return releases
    }

    private static let modifiers: [(UInt16, [GhosttyKey])] = [
        (UInt16(GHOSTTY_MODS_SHIFT), [GHOSTTY_KEY_SHIFT_RIGHT, GHOSTTY_KEY_SHIFT_LEFT]),
        (UInt16(GHOSTTY_MODS_CTRL), [GHOSTTY_KEY_CONTROL_RIGHT, GHOSTTY_KEY_CONTROL_LEFT]),
        (UInt16(GHOSTTY_MODS_ALT), [GHOSTTY_KEY_ALT_RIGHT, GHOSTTY_KEY_ALT_LEFT]),
        (UInt16(GHOSTTY_MODS_SUPER), [GHOSTTY_KEY_META_RIGHT, GHOSTTY_KEY_META_LEFT])
    ]
}
