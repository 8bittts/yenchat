extension FixedWidthInteger {
    /// Toward zero, limited to the range of the type, and 0 for a value that is not a number.
    /// A setting, a script and a program can all send a number that `init(_:)` ends the process for.
    init(saturating value: Double) {
        self = value.isNaN ? 0 : Self(exactly: value.rounded(.towardZero)) ?? (value < 0 ? .min : .max)
    }
}

enum BindingActionParameter: Sendable {
    case choice([String], hasDefault: Bool = false)
    case unsigned, signed, lines, float, resize, write

    private static let rules: [String: Self] = [
        "copy_to_clipboard": .choice(["plain", "vt", "html", "mixed"], hasDefault: true),
        "new_split": .choice(["right", "down", "left", "up", "auto"], hasDefault: true),
        "open_config": .choice(["os_open", "new_window"], hasDefault: true),
        "close_tab": .choice(["this", "other", "right"], hasDefault: true),
        "navigate_search": .choice(["previous", "next"]),
        "adjust_selection": .choice([
            "left", "right", "up", "down", "page_up", "page_down", "home", "end",
            "beginning_of_line", "end_of_line"
        ]),
        "goto_split": .choice(["previous", "next", "up", "down", "left", "right", "top", "bottom"]),
        "goto_window": .choice(["previous", "next"]),
        "inspector": .choice(["toggle", "show", "hide"]),
        "set_window_theme": .choice(["config", "system", "light", "dark"]),
        "crash": .choice(["main", "io", "render"]),
        "goto_tab": .unsigned, "scroll_to_row": .unsigned, "move_tab": .signed,
        "scroll_page_lines": .lines, "jump_to_prompt": .lines,
        "increase_font_size": .float, "decrease_font_size": .float,
        "set_font_size": .float, "scroll_page_fractional": .float,
        "resize_split": .resize,
        "write_scrollback_file": .write, "write_screen_file": .write, "write_selection_file": .write
    ]

    static func validate(_ name: String, parameter: ArraySlice<UInt8>?) throws(BindingDeclaration.ParseError) {
        guard let rule = rules[name] else { throw .invalidAction }
        guard let parameter else {
            guard case .choice(_, true) = rule else { throw .invalidFormat }
            return
        }
        guard !parameter.isEmpty, parameter.allSatisfy({ (0x21...0x7e).contains($0) }),
              rule.accepts(String(decoding: parameter, as: UTF8.self)) else { throw .invalidFormat }
    }

    private func accepts(_ value: String) -> Bool {
        switch self {
        case .choice(let names, _): return names.contains(value)
        case .unsigned: return Self.integer(value, as: UInt.self)
        case .signed: return Self.integer(value, as: Int.self)
        case .lines: return Self.integer(value, as: Int16.self)
        case .float: return ConfigurationFloat.spelling(value).flatMap(Float.init) != nil
        case .resize:
            let parts = value.split(separator: ",", omittingEmptySubsequences: false)
            return parts.count == 2 && ["up", "down", "left", "right"].contains(parts[0])
                && Self.integer(String(parts[1]), as: UInt16.self)
        case .write:
            let parts = value.split(separator: ",", omittingEmptySubsequences: false)
            guard ["copy", "paste", "open"].contains(parts[0]) else { return false }
            return parts.count == 1 || (parts.count == 2 && ["plain", "vt", "html"].contains(parts[1]))
        }
    }

    private static func integer<T: FixedWidthInteger>(_ value: String, as _: T.Type) -> Bool {
        number(value, as: T.self) != nil
    }

    static func number<T: FixedWidthInteger>(_ value: some StringProtocol, as _: T.Type = T.self) -> T? {
        // Zig permits consecutive underscores inside a decimal integer, including a signed one.
        let digits = value.dropFirst(value.first == "+" || value.first == "-" ? 1 : 0)
        guard digits.first != "_", digits.last != "_" else { return nil }
        return T(String(value).filter { $0 != "_" }, radix: 10)
    }
}
