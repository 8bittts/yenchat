import AppKit
import GhosttyVt

extension KeyInput {
    /// Apply Option-as-Alt before supplying translation modifiers.
    @MainActor public init(synthesizing key: GhosttyKey, action: Action, mods: UInt16, translationMods: UInt16) {
        self.init(synthesizing: key, action: action, mods: mods, translationMods: translationMods) { code, flags in
            guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                                               timestamp: 0, windowNumber: 0, context: nil, characters: "",
                                               charactersIgnoringModifiers: "", isARepeat: false, keyCode: code),
                  let value = event.characters(byApplyingModifiers: flags), value.count == 1 else { return nil }
            return value.first
        }
    }

    @MainActor init(synthesizing key: GhosttyKey, action: Action, mods: UInt16, translationMods: UInt16,
                    translate: (UInt16, NSEvent.ModifierFlags) -> Character?) {
        self.init(key: key, action: action, mods: mods,
                  consumedMods: translationMods & ~UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_SUPER))
        guard let code = Self.layoutCode(for: key) else { return }

        func translated(_ flags: NSEvent.ModifierFlags) -> String {
            guard let character = translate(code, flags), let first = character.unicodeScalars.first,
                  first.value >= 0x20, first.value != 0x7f else { return "" }
            // A layout can produce private-use text outside AppKit's function keys.
            let functions = NSEvent.SpecialKey.upArrow.rawValue...NSEvent.SpecialKey.modeSwitch.rawValue
            return functions.contains(Int(first.value)) ? "" : String(character)
        }

        let base = translated([])
        unshifted = base.unicodeScalars.first?.value ?? 0
        guard action != .release else { return }
        var flags: NSEvent.ModifierFlags = []
        if translationMods & UInt16(GHOSTTY_MODS_SHIFT) != 0 { flags.insert(.shift) }
        if translationMods & UInt16(GHOSTTY_MODS_ALT) != 0 { flags.insert(.option) }
        if translationMods & UInt16(GHOSTTY_MODS_SUPER) != 0 { flags.insert(.command) }
        text = flags.isEmpty ? base : translated(flags)
    }

    private static func layoutCode(for key: GhosttyKey) -> UInt16? {
        // Functional keys go directly to the VT encoder, even if a layout returns text.
        switch key.rawValue {
        case GHOSTTY_KEY_BACKQUOTE.rawValue...GHOSTTY_KEY_SLASH.rawValue,
             GHOSTTY_KEY_SPACE.rawValue, GHOSTTY_KEY_NUMPAD_0.rawValue...GHOSTTY_KEY_NUMPAD_ADD.rawValue,
             GHOSTTY_KEY_NUMPAD_DECIMAL.rawValue, GHOSTTY_KEY_NUMPAD_DIVIDE.rawValue,
             GHOSTTY_KEY_NUMPAD_EQUAL.rawValue, GHOSTTY_KEY_NUMPAD_MULTIPLY.rawValue,
             GHOSTTY_KEY_NUMPAD_SUBTRACT.rawValue:
            return KeyMap.table.first { $0.value == key }?.key
        // Scripted input uses the inherited layout codes even without a physical event mapping.
        case GHOSTTY_KEY_AUDIO_VOLUME_UP.rawValue: return 0x48
        case GHOSTTY_KEY_AUDIO_VOLUME_DOWN.rawValue: return 0x49
        case GHOSTTY_KEY_AUDIO_VOLUME_MUTE.rawValue: return 0x4a
        case GHOSTTY_KEY_NUMPAD_COMMA.rawValue:
            return 0x5f
        default:
            return nil
        }
    }
}
