import GhosttyVt

extension BindingTrigger {
    struct Parsed: Sendable {
        let spelling: String
        let trigger: BindingTrigger
    }

    enum ParseError: Error, Equatable { case invalidFormat }

    static func parse(bytes: some Collection<UInt8>) throws(ParseError) -> Parsed {
        guard let spelling = String(validating: bytes, as: UTF8.self) else { throw .invalidFormat }
        return try parse(spelling)
    }

    /// Parse one trigger after the caller has separated flags, sequences and actions.
    static func parse(_ spelling: String) throws(ParseError) -> Parsed {
        guard !spelling.isEmpty else { throw .invalidFormat }
        var remaining = spelling.utf8[...]
        var mods: UInt16 = 0
        // The engine treats an unidentified key as unset, including on modifier-only triggers.
        var key = "unidentified"
        while !remaining.isEmpty {
            let end = remaining.firstIndex(of: UInt8(ascii: "+")) ?? remaining.endIndex
            let part = String(decoding: remaining[..<end], as: UTF8.self)
            remaining = remaining[end...].dropFirst()
            if let bit = modifier(part) {
                guard mods & bit == 0 else { throw .invalidFormat }
                mods |= bit
            } else {
                guard key.lowercased() == "unidentified" else { throw .invalidFormat }
                key = part
            }
        }
        return Parsed(spelling: spelling, trigger: try resolve(key, mods: mods))
    }

    private static func modifier(_ part: String) -> UInt16? {
        switch part {
        case "shift": UInt16(GHOSTTY_MODS_SHIFT)
        case "ctrl", "control": UInt16(GHOSTTY_MODS_CTRL)
        case "alt", "opt", "option": UInt16(GHOSTTY_MODS_ALT)
        case "super", "cmd", "command": UInt16(GHOSTTY_MODS_SUPER)
        case "caps_lock": UInt16(GHOSTTY_MODS_CAPS_LOCK)
        case "num_lock": UInt16(GHOSTTY_MODS_NUM_LOCK)
        default: nil
        }
    }

    private static func resolve(_ name: String, mods: UInt16) throws(ParseError) -> Self {
        if name.isEmpty { return .unicode("+", mods: mods) }
        var scalars = name.unicodeScalars.makeIterator()
        if let scalar = scalars.next(), scalars.next() == nil { return .unicode(scalar, mods: mods) }

        // Symbolic names compare ASCII bytes. Swift strings also equate K and the Kelvin sign.
        guard name.utf8.allSatisfy({ $0 < 128 }) else { throw .invalidFormat }
        if name == "catch_all" { return .catchAll(mods: mods) }
        if let scalar = characterNames[name] { return .unicode(scalar, mods: mods) }
        if let key = physicalKey(name) { return .physical(key, mods: mods) }

        let prefix = "physical:"
        let legacy = name.hasPrefix(prefix) ? String(name.dropFirst(prefix.count)) : name
        guard let key = legacyKeys[legacy] else { throw .invalidFormat }
        return .physical(key, mods: mods)
    }

    private static func physicalKey(_ name: String) -> GhosttyKey? {
        if let key = physicalKeys[name.lowercased()] { return key }
        var snake = ""
        for character in name {
            guard character.isLetter || character.isNumber else { return nil }
            if !snake.isEmpty && (character.isUppercase || character.isNumber) { snake.append("_") }
            snake.append(contentsOf: character.lowercased())
        }
        return physicalKeys[snake]
    }

    private static let characterNames: [String: Unicode.Scalar] = [
        "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
        "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
        "plus": "+", "apostrophe": "'"
    ]

    private static let legacyKeys: [String: GhosttyKey] = [
        "zero": GHOSTTY_KEY_DIGIT_0, "one": GHOSTTY_KEY_DIGIT_1, "two": GHOSTTY_KEY_DIGIT_2,
        "three": GHOSTTY_KEY_DIGIT_3, "four": GHOSTTY_KEY_DIGIT_4, "five": GHOSTTY_KEY_DIGIT_5,
        "six": GHOSTTY_KEY_DIGIT_6, "seven": GHOSTTY_KEY_DIGIT_7, "eight": GHOSTTY_KEY_DIGIT_8,
        "nine": GHOSTTY_KEY_DIGIT_9, "apostrophe": GHOSTTY_KEY_QUOTE, "grave_accent": GHOSTTY_KEY_BACKQUOTE,
        "left_bracket": GHOSTTY_KEY_BRACKET_LEFT, "right_bracket": GHOSTTY_KEY_BRACKET_RIGHT,
        "up": GHOSTTY_KEY_ARROW_UP, "down": GHOSTTY_KEY_ARROW_DOWN, "left": GHOSTTY_KEY_ARROW_LEFT,
        "right": GHOSTTY_KEY_ARROW_RIGHT, "kp_0": GHOSTTY_KEY_NUMPAD_0, "kp_1": GHOSTTY_KEY_NUMPAD_1,
        "kp_2": GHOSTTY_KEY_NUMPAD_2, "kp_3": GHOSTTY_KEY_NUMPAD_3, "kp_4": GHOSTTY_KEY_NUMPAD_4,
        "kp_5": GHOSTTY_KEY_NUMPAD_5, "kp_6": GHOSTTY_KEY_NUMPAD_6, "kp_7": GHOSTTY_KEY_NUMPAD_7,
        "kp_8": GHOSTTY_KEY_NUMPAD_8, "kp_9": GHOSTTY_KEY_NUMPAD_9, "kp_add": GHOSTTY_KEY_NUMPAD_ADD,
        "kp_subtract": GHOSTTY_KEY_NUMPAD_SUBTRACT, "kp_multiply": GHOSTTY_KEY_NUMPAD_MULTIPLY,
        "kp_divide": GHOSTTY_KEY_NUMPAD_DIVIDE, "kp_decimal": GHOSTTY_KEY_NUMPAD_DECIMAL,
        "kp_enter": GHOSTTY_KEY_NUMPAD_ENTER, "kp_equal": GHOSTTY_KEY_NUMPAD_EQUAL,
        "kp_separator": GHOSTTY_KEY_NUMPAD_SEPARATOR, "kp_left": GHOSTTY_KEY_NUMPAD_LEFT,
        "kp_right": GHOSTTY_KEY_NUMPAD_RIGHT, "kp_up": GHOSTTY_KEY_NUMPAD_UP, "kp_down": GHOSTTY_KEY_NUMPAD_DOWN,
        "kp_page_up": GHOSTTY_KEY_NUMPAD_PAGE_UP, "kp_page_down": GHOSTTY_KEY_NUMPAD_PAGE_DOWN,
        "kp_home": GHOSTTY_KEY_NUMPAD_HOME, "kp_end": GHOSTTY_KEY_NUMPAD_END,
        "kp_insert": GHOSTTY_KEY_NUMPAD_INSERT, "kp_delete": GHOSTTY_KEY_NUMPAD_DELETE,
        "kp_begin": GHOSTTY_KEY_NUMPAD_BEGIN, "left_shift": GHOSTTY_KEY_SHIFT_LEFT,
        "right_shift": GHOSTTY_KEY_SHIFT_RIGHT, "left_control": GHOSTTY_KEY_CONTROL_LEFT,
        "right_control": GHOSTTY_KEY_CONTROL_RIGHT, "left_alt": GHOSTTY_KEY_ALT_LEFT,
        "right_alt": GHOSTTY_KEY_ALT_RIGHT, "left_super": GHOSTTY_KEY_META_LEFT,
        "right_super": GHOSTTY_KEY_META_RIGHT,
    ]

    private static let physicalKeys: [String: GhosttyKey] = [
        "unidentified": GHOSTTY_KEY_UNIDENTIFIED, "backquote": GHOSTTY_KEY_BACKQUOTE,
        "backslash": GHOSTTY_KEY_BACKSLASH, "bracket_left": GHOSTTY_KEY_BRACKET_LEFT,
        "bracket_right": GHOSTTY_KEY_BRACKET_RIGHT, "comma": GHOSTTY_KEY_COMMA, "digit_0": GHOSTTY_KEY_DIGIT_0,
        "digit_1": GHOSTTY_KEY_DIGIT_1, "digit_2": GHOSTTY_KEY_DIGIT_2, "digit_3": GHOSTTY_KEY_DIGIT_3,
        "digit_4": GHOSTTY_KEY_DIGIT_4, "digit_5": GHOSTTY_KEY_DIGIT_5, "digit_6": GHOSTTY_KEY_DIGIT_6,
        "digit_7": GHOSTTY_KEY_DIGIT_7, "digit_8": GHOSTTY_KEY_DIGIT_8, "digit_9": GHOSTTY_KEY_DIGIT_9,
        "equal": GHOSTTY_KEY_EQUAL, "intl_backslash": GHOSTTY_KEY_INTL_BACKSLASH, "intl_ro": GHOSTTY_KEY_INTL_RO,
        "intl_yen": GHOSTTY_KEY_INTL_YEN, "key_a": GHOSTTY_KEY_A, "key_b": GHOSTTY_KEY_B, "key_c": GHOSTTY_KEY_C,
        "key_d": GHOSTTY_KEY_D, "key_e": GHOSTTY_KEY_E, "key_f": GHOSTTY_KEY_F, "key_g": GHOSTTY_KEY_G,
        "key_h": GHOSTTY_KEY_H, "key_i": GHOSTTY_KEY_I, "key_j": GHOSTTY_KEY_J, "key_k": GHOSTTY_KEY_K,
        "key_l": GHOSTTY_KEY_L, "key_m": GHOSTTY_KEY_M, "key_n": GHOSTTY_KEY_N, "key_o": GHOSTTY_KEY_O,
        "key_p": GHOSTTY_KEY_P, "key_q": GHOSTTY_KEY_Q, "key_r": GHOSTTY_KEY_R, "key_s": GHOSTTY_KEY_S,
        "key_t": GHOSTTY_KEY_T, "key_u": GHOSTTY_KEY_U, "key_v": GHOSTTY_KEY_V, "key_w": GHOSTTY_KEY_W,
        "key_x": GHOSTTY_KEY_X, "key_y": GHOSTTY_KEY_Y, "key_z": GHOSTTY_KEY_Z, "minus": GHOSTTY_KEY_MINUS,
        "period": GHOSTTY_KEY_PERIOD, "quote": GHOSTTY_KEY_QUOTE, "semicolon": GHOSTTY_KEY_SEMICOLON,
        "slash": GHOSTTY_KEY_SLASH, "alt_left": GHOSTTY_KEY_ALT_LEFT, "alt_right": GHOSTTY_KEY_ALT_RIGHT,
        "backspace": GHOSTTY_KEY_BACKSPACE, "caps_lock": GHOSTTY_KEY_CAPS_LOCK,
        "context_menu": GHOSTTY_KEY_CONTEXT_MENU, "control_left": GHOSTTY_KEY_CONTROL_LEFT,
        "control_right": GHOSTTY_KEY_CONTROL_RIGHT, "enter": GHOSTTY_KEY_ENTER,
        "meta_left": GHOSTTY_KEY_META_LEFT, "meta_right": GHOSTTY_KEY_META_RIGHT,
        "shift_left": GHOSTTY_KEY_SHIFT_LEFT, "shift_right": GHOSTTY_KEY_SHIFT_RIGHT, "space": GHOSTTY_KEY_SPACE,
        "tab": GHOSTTY_KEY_TAB, "convert": GHOSTTY_KEY_CONVERT, "kana_mode": GHOSTTY_KEY_KANA_MODE,
        "non_convert": GHOSTTY_KEY_NON_CONVERT, "delete": GHOSTTY_KEY_DELETE, "end": GHOSTTY_KEY_END,
        "help": GHOSTTY_KEY_HELP, "home": GHOSTTY_KEY_HOME, "insert": GHOSTTY_KEY_INSERT,
        "page_down": GHOSTTY_KEY_PAGE_DOWN, "page_up": GHOSTTY_KEY_PAGE_UP, "arrow_down": GHOSTTY_KEY_ARROW_DOWN,
        "arrow_left": GHOSTTY_KEY_ARROW_LEFT, "arrow_right": GHOSTTY_KEY_ARROW_RIGHT,
        "arrow_up": GHOSTTY_KEY_ARROW_UP, "num_lock": GHOSTTY_KEY_NUM_LOCK, "numpad_0": GHOSTTY_KEY_NUMPAD_0,
        "numpad_1": GHOSTTY_KEY_NUMPAD_1, "numpad_2": GHOSTTY_KEY_NUMPAD_2, "numpad_3": GHOSTTY_KEY_NUMPAD_3,
        "numpad_4": GHOSTTY_KEY_NUMPAD_4, "numpad_5": GHOSTTY_KEY_NUMPAD_5, "numpad_6": GHOSTTY_KEY_NUMPAD_6,
        "numpad_7": GHOSTTY_KEY_NUMPAD_7, "numpad_8": GHOSTTY_KEY_NUMPAD_8, "numpad_9": GHOSTTY_KEY_NUMPAD_9,
        "numpad_add": GHOSTTY_KEY_NUMPAD_ADD, "numpad_backspace": GHOSTTY_KEY_NUMPAD_BACKSPACE,
        "numpad_clear": GHOSTTY_KEY_NUMPAD_CLEAR, "numpad_clear_entry": GHOSTTY_KEY_NUMPAD_CLEAR_ENTRY,
        "numpad_comma": GHOSTTY_KEY_NUMPAD_COMMA, "numpad_decimal": GHOSTTY_KEY_NUMPAD_DECIMAL,
        "numpad_divide": GHOSTTY_KEY_NUMPAD_DIVIDE, "numpad_enter": GHOSTTY_KEY_NUMPAD_ENTER,
        "numpad_equal": GHOSTTY_KEY_NUMPAD_EQUAL, "numpad_memory_add": GHOSTTY_KEY_NUMPAD_MEMORY_ADD,
        "numpad_memory_clear": GHOSTTY_KEY_NUMPAD_MEMORY_CLEAR,
        "numpad_memory_recall": GHOSTTY_KEY_NUMPAD_MEMORY_RECALL,
        "numpad_memory_store": GHOSTTY_KEY_NUMPAD_MEMORY_STORE,
        "numpad_memory_subtract": GHOSTTY_KEY_NUMPAD_MEMORY_SUBTRACT,
        "numpad_multiply": GHOSTTY_KEY_NUMPAD_MULTIPLY, "numpad_paren_left": GHOSTTY_KEY_NUMPAD_PAREN_LEFT,
        "numpad_paren_right": GHOSTTY_KEY_NUMPAD_PAREN_RIGHT, "numpad_subtract": GHOSTTY_KEY_NUMPAD_SUBTRACT,
        "numpad_separator": GHOSTTY_KEY_NUMPAD_SEPARATOR, "numpad_up": GHOSTTY_KEY_NUMPAD_UP,
        "numpad_down": GHOSTTY_KEY_NUMPAD_DOWN, "numpad_right": GHOSTTY_KEY_NUMPAD_RIGHT,
        "numpad_left": GHOSTTY_KEY_NUMPAD_LEFT, "numpad_begin": GHOSTTY_KEY_NUMPAD_BEGIN,
        "numpad_home": GHOSTTY_KEY_NUMPAD_HOME, "numpad_end": GHOSTTY_KEY_NUMPAD_END,
        "numpad_insert": GHOSTTY_KEY_NUMPAD_INSERT, "numpad_delete": GHOSTTY_KEY_NUMPAD_DELETE,
        "numpad_page_up": GHOSTTY_KEY_NUMPAD_PAGE_UP, "numpad_page_down": GHOSTTY_KEY_NUMPAD_PAGE_DOWN,
        "escape": GHOSTTY_KEY_ESCAPE, "f1": GHOSTTY_KEY_F1, "f2": GHOSTTY_KEY_F2, "f3": GHOSTTY_KEY_F3,
        "f4": GHOSTTY_KEY_F4, "f5": GHOSTTY_KEY_F5, "f6": GHOSTTY_KEY_F6, "f7": GHOSTTY_KEY_F7,
        "f8": GHOSTTY_KEY_F8, "f9": GHOSTTY_KEY_F9, "f10": GHOSTTY_KEY_F10, "f11": GHOSTTY_KEY_F11,
        "f12": GHOSTTY_KEY_F12, "f13": GHOSTTY_KEY_F13, "f14": GHOSTTY_KEY_F14, "f15": GHOSTTY_KEY_F15,
        "f16": GHOSTTY_KEY_F16, "f17": GHOSTTY_KEY_F17, "f18": GHOSTTY_KEY_F18, "f19": GHOSTTY_KEY_F19,
        "f20": GHOSTTY_KEY_F20, "f21": GHOSTTY_KEY_F21, "f22": GHOSTTY_KEY_F22, "f23": GHOSTTY_KEY_F23,
        "f24": GHOSTTY_KEY_F24, "f25": GHOSTTY_KEY_F25, "fn": GHOSTTY_KEY_FN, "fn_lock": GHOSTTY_KEY_FN_LOCK,
        "print_screen": GHOSTTY_KEY_PRINT_SCREEN, "scroll_lock": GHOSTTY_KEY_SCROLL_LOCK,
        "pause": GHOSTTY_KEY_PAUSE, "browser_back": GHOSTTY_KEY_BROWSER_BACK,
        "browser_favorites": GHOSTTY_KEY_BROWSER_FAVORITES, "browser_forward": GHOSTTY_KEY_BROWSER_FORWARD,
        "browser_home": GHOSTTY_KEY_BROWSER_HOME, "browser_refresh": GHOSTTY_KEY_BROWSER_REFRESH,
        "browser_search": GHOSTTY_KEY_BROWSER_SEARCH, "browser_stop": GHOSTTY_KEY_BROWSER_STOP,
        "eject": GHOSTTY_KEY_EJECT, "launch_app_1": GHOSTTY_KEY_LAUNCH_APP_1,
        "launch_app_2": GHOSTTY_KEY_LAUNCH_APP_2, "launch_mail": GHOSTTY_KEY_LAUNCH_MAIL,
        "media_play_pause": GHOSTTY_KEY_MEDIA_PLAY_PAUSE, "media_select": GHOSTTY_KEY_MEDIA_SELECT,
        "media_stop": GHOSTTY_KEY_MEDIA_STOP, "media_track_next": GHOSTTY_KEY_MEDIA_TRACK_NEXT,
        "media_track_previous": GHOSTTY_KEY_MEDIA_TRACK_PREVIOUS, "power": GHOSTTY_KEY_POWER,
        "sleep": GHOSTTY_KEY_SLEEP, "audio_volume_down": GHOSTTY_KEY_AUDIO_VOLUME_DOWN,
        "audio_volume_mute": GHOSTTY_KEY_AUDIO_VOLUME_MUTE, "audio_volume_up": GHOSTTY_KEY_AUDIO_VOLUME_UP,
        "wake_up": GHOSTTY_KEY_WAKE_UP, "copy": GHOSTTY_KEY_COPY, "cut": GHOSTTY_KEY_CUT,
        "paste": GHOSTTY_KEY_PASTE,
    ]
}
