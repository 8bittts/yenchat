// The physical key a macOS virtual key code names, and the GHOSTTY_MODS_*
// bits an AppKit modifier set names. This maps host codes to the library's
// key names only; the library does all protocol encoding.
import AppKit
import GhosttyVt

public enum KeyMap {
    /// macOS virtual key codes (Carbon kVK_*) to W3C physical keys.
    static let table: [UInt16: GhosttyKey] = [
        0x00: GHOSTTY_KEY_A, 0x0B: GHOSTTY_KEY_B, 0x08: GHOSTTY_KEY_C, 0x02: GHOSTTY_KEY_D, 0x0E: GHOSTTY_KEY_E,
        0x03: GHOSTTY_KEY_F, 0x05: GHOSTTY_KEY_G, 0x04: GHOSTTY_KEY_H, 0x22: GHOSTTY_KEY_I, 0x26: GHOSTTY_KEY_J,
        0x28: GHOSTTY_KEY_K, 0x25: GHOSTTY_KEY_L, 0x2E: GHOSTTY_KEY_M, 0x2D: GHOSTTY_KEY_N, 0x1F: GHOSTTY_KEY_O,
        0x23: GHOSTTY_KEY_P, 0x0C: GHOSTTY_KEY_Q, 0x0F: GHOSTTY_KEY_R, 0x01: GHOSTTY_KEY_S, 0x11: GHOSTTY_KEY_T,
        0x20: GHOSTTY_KEY_U, 0x09: GHOSTTY_KEY_V, 0x0D: GHOSTTY_KEY_W, 0x07: GHOSTTY_KEY_X, 0x10: GHOSTTY_KEY_Y,
        0x06: GHOSTTY_KEY_Z,
        0x1D: GHOSTTY_KEY_DIGIT_0, 0x12: GHOSTTY_KEY_DIGIT_1, 0x13: GHOSTTY_KEY_DIGIT_2, 0x14: GHOSTTY_KEY_DIGIT_3,
        0x15: GHOSTTY_KEY_DIGIT_4, 0x17: GHOSTTY_KEY_DIGIT_5, 0x16: GHOSTTY_KEY_DIGIT_6, 0x1A: GHOSTTY_KEY_DIGIT_7,
        0x1C: GHOSTTY_KEY_DIGIT_8, 0x19: GHOSTTY_KEY_DIGIT_9,
        0x32: GHOSTTY_KEY_BACKQUOTE, 0x2A: GHOSTTY_KEY_BACKSLASH, 0x21: GHOSTTY_KEY_BRACKET_LEFT,
        0x1E: GHOSTTY_KEY_BRACKET_RIGHT, 0x2B: GHOSTTY_KEY_COMMA, 0x18: GHOSTTY_KEY_EQUAL, 0x1B: GHOSTTY_KEY_MINUS,
        0x2F: GHOSTTY_KEY_PERIOD, 0x27: GHOSTTY_KEY_QUOTE, 0x29: GHOSTTY_KEY_SEMICOLON, 0x2C: GHOSTTY_KEY_SLASH,
        0x0A: GHOSTTY_KEY_INTL_BACKSLASH, 0x5E: GHOSTTY_KEY_INTL_RO, 0x5D: GHOSTTY_KEY_INTL_YEN,
        0x24: GHOSTTY_KEY_ENTER, 0x30: GHOSTTY_KEY_TAB, 0x31: GHOSTTY_KEY_SPACE, 0x33: GHOSTTY_KEY_BACKSPACE,
        0x35: GHOSTTY_KEY_ESCAPE, 0x75: GHOSTTY_KEY_DELETE, 0x73: GHOSTTY_KEY_HOME, 0x77: GHOSTTY_KEY_END,
        0x74: GHOSTTY_KEY_PAGE_UP, 0x79: GHOSTTY_KEY_PAGE_DOWN, 0x72: GHOSTTY_KEY_INSERT,
        0x7B: GHOSTTY_KEY_ARROW_LEFT, 0x7C: GHOSTTY_KEY_ARROW_RIGHT, 0x7D: GHOSTTY_KEY_ARROW_DOWN,
        0x7E: GHOSTTY_KEY_ARROW_UP,
        0x7A: GHOSTTY_KEY_F1, 0x78: GHOSTTY_KEY_F2, 0x63: GHOSTTY_KEY_F3, 0x76: GHOSTTY_KEY_F4, 0x60: GHOSTTY_KEY_F5,
        0x61: GHOSTTY_KEY_F6, 0x62: GHOSTTY_KEY_F7, 0x64: GHOSTTY_KEY_F8, 0x65: GHOSTTY_KEY_F9,
        0x6D: GHOSTTY_KEY_F10, 0x67: GHOSTTY_KEY_F11, 0x6F: GHOSTTY_KEY_F12,
        0x69: GHOSTTY_KEY_F13, 0x6B: GHOSTTY_KEY_F14, 0x71: GHOSTTY_KEY_F15, 0x6A: GHOSTTY_KEY_F16,
        0x40: GHOSTTY_KEY_F17, 0x4F: GHOSTTY_KEY_F18, 0x50: GHOSTTY_KEY_F19, 0x5A: GHOSTTY_KEY_F20,
        0x47: GHOSTTY_KEY_NUM_LOCK, 0x6E: GHOSTTY_KEY_CONTEXT_MENU,
        0x38: GHOSTTY_KEY_SHIFT_LEFT, 0x3C: GHOSTTY_KEY_SHIFT_RIGHT, 0x3B: GHOSTTY_KEY_CONTROL_LEFT,
        0x3E: GHOSTTY_KEY_CONTROL_RIGHT, 0x3A: GHOSTTY_KEY_ALT_LEFT, 0x3D: GHOSTTY_KEY_ALT_RIGHT,
        0x37: GHOSTTY_KEY_META_LEFT, 0x36: GHOSTTY_KEY_META_RIGHT, 0x39: GHOSTTY_KEY_CAPS_LOCK,
        0x52: GHOSTTY_KEY_NUMPAD_0, 0x53: GHOSTTY_KEY_NUMPAD_1, 0x54: GHOSTTY_KEY_NUMPAD_2,
        0x55: GHOSTTY_KEY_NUMPAD_3, 0x56: GHOSTTY_KEY_NUMPAD_4, 0x57: GHOSTTY_KEY_NUMPAD_5,
        0x58: GHOSTTY_KEY_NUMPAD_6, 0x59: GHOSTTY_KEY_NUMPAD_7, 0x5B: GHOSTTY_KEY_NUMPAD_8,
        0x5C: GHOSTTY_KEY_NUMPAD_9, 0x41: GHOSTTY_KEY_NUMPAD_DECIMAL, 0x4B: GHOSTTY_KEY_NUMPAD_DIVIDE,
        0x43: GHOSTTY_KEY_NUMPAD_MULTIPLY, 0x4E: GHOSTTY_KEY_NUMPAD_SUBTRACT, 0x45: GHOSTTY_KEY_NUMPAD_ADD,
        0x4C: GHOSTTY_KEY_NUMPAD_ENTER, 0x51: GHOSTTY_KEY_NUMPAD_EQUAL,
        0x5F: GHOSTTY_KEY_NUMPAD_COMMA,
    ]

    public static func key(forKeyCode code: UInt16) -> GhosttyKey {
        table[code] ?? GHOSTTY_KEY_UNIDENTIFIED
    }

    static func isModifier(_ key: GhosttyKey) -> Bool {
        switch key {
        case GHOSTTY_KEY_SHIFT_LEFT, GHOSTTY_KEY_SHIFT_RIGHT,
             GHOSTTY_KEY_CONTROL_LEFT, GHOSTTY_KEY_CONTROL_RIGHT,
             GHOSTTY_KEY_ALT_LEFT, GHOSTTY_KEY_ALT_RIGHT,
             GHOSTTY_KEY_META_LEFT, GHOSTTY_KEY_META_RIGHT: true
        default: false
        }
    }

    /// The modifiers that made a key's text. macOS does not say, so the reference takes all but
    /// Control and Command (NSEvent+Extension.swift, yenKeyEvent).
    static func consumed(_ mods: UInt16) -> UInt16 {
        mods & ~UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_SUPER)
    }

    /// AppKit modifier flags to GHOSTTY_MODS_* bits, with the right-side bits
    /// from the device-dependent flags.
    public static func mods(_ flags: NSEvent.ModifierFlags) -> UInt16 {
        var m: UInt16 = 0
        if flags.contains(.shift) { m |= UInt16(GHOSTTY_MODS_SHIFT) }
        if flags.contains(.control) { m |= UInt16(GHOSTTY_MODS_CTRL) }
        if flags.contains(.option) { m |= UInt16(GHOSTTY_MODS_ALT) }
        if flags.contains(.command) { m |= UInt16(GHOSTTY_MODS_SUPER) }
        if flags.contains(.capsLock) { m |= UInt16(GHOSTTY_MODS_CAPS_LOCK) }
        let raw = flags.rawValue
        if raw & 0x04 != 0 { m |= UInt16(GHOSTTY_MODS_SHIFT_SIDE) }   // NX_DEVICERSHIFTKEYMASK
        if raw & 0x2000 != 0 { m |= UInt16(GHOSTTY_MODS_CTRL_SIDE) }  // NX_DEVICERCTLKEYMASK
        if raw & 0x40 != 0 { m |= UInt16(GHOSTTY_MODS_ALT_SIDE) }     // NX_DEVICERALTKEYMASK
        if raw & 0x10 != 0 { m |= UInt16(GHOSTTY_MODS_SUPER_SIDE) }   // NX_DEVICERCMDKEYMASK
        return m
    }

    private static func printable(_ characters: String?) -> String {
        guard let characters, characters.unicodeScalars.allSatisfy({
            $0.value >= 0x20 && $0.value != 0x7F && !(0xF700...0xF8FF).contains($0.value)
        }) else { return "" }
        return characters
    }

    /// The key event AppKit delivered, as the encoder needs it.
    @MainActor
    public static func input(_ event: NSEvent) -> KeyInput {
        let mods = mods(event.modifierFlags)
        // charactersIgnoringModifiers retains Shift, including shifted punctuation.
        let base = printable(event.characters(byApplyingModifiers: []))
        var text = event.type == .keyDown ? (event.characters ?? "") : ""
        if event.modifierFlags.contains(.control), text.unicodeScalars.count == 1,
           let scalar = text.unicodeScalars.first, scalar.value < 0x20 || scalar.value == 0x7F {
            if scalar.value == 0x7F, event.charactersIgnoringModifiers == "?" {
                text = "?"
            } else {
                text = event.characters(byApplyingModifiers: event.modifierFlags.subtracting(.control)) ?? ""
            }
        }
        let action: KeyInput.Action = event.type == .keyUp ? .release : (event.isARepeat ? .repeatPress : .press)
        return KeyInput(key: key(forKeyCode: event.keyCode), action: action, mods: mods,
                        consumedMods: consumed(mods), text: printable(text),
                        unshifted: base.unicodeScalars.first?.value ?? 0)
    }
}
