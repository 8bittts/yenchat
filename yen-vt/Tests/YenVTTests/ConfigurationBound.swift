import GhosttyVt
@testable import YenVT

/// Bindings and remaps in a form that does not depend on order or on the spelling of a number.
/// `+show-config` prints no flags, so flags are not compared here.
enum Bound {
    static func reread(_ lines: [String], key: String) -> ConfigurationBindings {
        var bytes: [UInt8] = []
        // The engine prints an empty binding set as an empty value, which a file reads as a reset.
        for line in ["clear"] + lines where !(key == "keybind" && line.isEmpty) {
            bytes += Array("\(key) = ".utf8)
            bytes += line.unicodeScalars.map { UInt8($0.value) }
            bytes.append(0x0a)
        }
        return ConfigurationBindings(ConfigurationFile(bytes: bytes, source: "engine"))
    }

    static func lines(of bindings: ConfigurationBindings) -> [String] {
        let tables = bindings.tables.flatMap { name, table in lines(table.entries, after: Shown.latin(name) + "/") }
        return (lines(bindings.root.entries, after: "") + tables).sorted()
    }

    private static func lines(_ entries: [BindingTrigger: BindingTable.Entry], after prefix: String) -> [String] {
        entries.flatMap { trigger, entry in
            let path = prefix + String(describing: trigger).replacing(/^.*Key\./, with: "(")
            switch entry {
            case .leader(let next): return lines(next, after: path + ">")
            case .leaf(let leaf): return [path + "=" + leaf.actions.map(action).joined(separator: " ")]
            }
        }
    }

    private static let implied = [
        "copy_to_clipboard": "mixed", "new_split": "auto", "open_config": "os_open", "close_tab": "this"
    ]

    private static func action(_ action: BindingDeclaration.Action) -> String {
        guard let parameter = action.parameter ?? implied[action.name].map({ Array($0.utf8) }) else { return action.name }
        let value: String
        if action.name.hasSuffix("font_size") || action.name == "scroll_page_fractional" {
            value = (ConfigurationFloat.parse(parameter) as Float?).map(ConfigurationFloat.decimal) ?? "?"
        } else if action.name.hasPrefix("write_"), !parameter.contains(UInt8(ascii: ",")) {
            value = Shown.latin(parameter) + ",plain"
        } else if let number: Int64 = ConfigurationInteger.parse(parameter, base: 10) {
            value = String(number)
        } else {
            value = Shown.latin(parameter)
        }
        return action.name + ":" + value
    }

    // MARK: Remaps

    private static let bits: [(name: String, key: Int32, side: Int32)] = [
        ("shift", GHOSTTY_MODS_SHIFT, GHOSTTY_MODS_SHIFT_SIDE), ("ctrl", GHOSTTY_MODS_CTRL, GHOSTTY_MODS_CTRL_SIDE),
        ("alt", GHOSTTY_MODS_ALT, GHOSTTY_MODS_ALT_SIDE), ("super", GHOSTTY_MODS_SUPER, GHOSTTY_MODS_SUPER_SIDE)
    ]

    /// Every state of the four modifiers and their sides.
    private static let states = (0..<256).map { state in
        bits.enumerated().reduce(UInt16(0)) { mods, bit in
            let key = state >> bit.offset & 1 == 1 ? bit.element.key : 0
            let side = state >> (bit.offset + 4) & 1 == 1 ? bit.element.side : 0
            return mods | UInt16(key) | UInt16(side)
        }
    }

    static func remaps(of bindings: ConfigurationBindings) -> [String] {
        states.map { mods in
            let input = KeyInput(key: GHOSTTY_KEY_A, mods: mods, text: "a")
            return "\(mods)>\(bindings.bindingInput(for: input).mods)"
        }
    }

    /// The engine's own rules in the order that it prints and tries them.
    static func remaps(_ lines: [String]) -> [String] {
        let rules = lines.filter { !$0.isEmpty }.map { line in
            let sides = line.split(separator: "=").map { name -> (mask: UInt16, value: UInt16) in
                let bit = bits.first { name.hasSuffix("_" + $0.name) }!
                let right = name.hasPrefix("right_") ? bit.side : 0
                return (UInt16(bit.key | bit.side), UInt16(bit.key | right))
            }
            return (from: sides[0], to: sides[1])
        }
        return states.map { mods in
            guard let rule = rules.first(where: { mods & $0.from.mask == $0.from.value }) else { return "\(mods)>\(mods)" }
            return "\(mods)>\(mods & ~rule.from.value | rule.to.value)"
        }
    }
}
