import GhosttyVt

extension ConfigurationBindings {
    struct ModifierRemaps: Sendable {
        private struct Modifier {
            enum Side: String { case left, right }

            let key: UInt16
            let rightBit: UInt16
            let side: Side?

            init?(_ bytes: ArraySlice<UInt8>) {
                var name = bytes
                if let separator = bytes.firstIndex(of: UInt8(ascii: "_")) {
                    let prefix = bytes[..<separator]
                    side = Side(rawValue: String(decoding: prefix, as: UTF8.self))
                    guard prefix.isEmpty || side != nil else { return nil }
                    name = bytes[(separator + 1)...]
                } else {
                    side = nil
                }
                guard let bit = BindingTrigger.modifier(String(decoding: name, as: UTF8.self)) else { return nil }
                key = bit
                switch bit {
                case UInt16(GHOSTTY_MODS_SHIFT): rightBit = UInt16(GHOSTTY_MODS_SHIFT_SIDE)
                case UInt16(GHOSTTY_MODS_CTRL): rightBit = UInt16(GHOSTTY_MODS_CTRL_SIDE)
                case UInt16(GHOSTTY_MODS_ALT): rightBit = UInt16(GHOSTTY_MODS_ALT_SIDE)
                case UInt16(GHOSTTY_MODS_SUPER): rightBit = UInt16(GHOSTTY_MODS_SUPER_SIDE)
                default: return nil
                }
            }
        }

        private struct Rule: Sendable {
            let mask: UInt16
            let source: UInt16
            var destination: UInt16
        }

        private var rules: [Rule] = []

        mutating func assign(_ value: [UInt8]?) throws(Diagnostic.Issue) {
            guard let value, !value.isEmpty else {
                rules.removeAll()
                return
            }
            guard let separator = value.firstIndex(of: UInt8(ascii: "=")),
                  let from = Modifier(value[..<separator]),
                  let to = Modifier(value[(separator + 1)...]) else { throw .invalidRemap(value) }

            let destination = to.side == .right ? to.key | to.rightBit : to.key
            if from.side != .right { set(from, right: false, destination: destination) }
            if from.side != .left { set(from, right: true, destination: destination) }
        }

        private mutating func set(_ from: Modifier, right: Bool, destination: UInt16) {
            let mask = from.key | from.rightBit
            let source = right ? mask : from.key
            if let index = rules.firstIndex(where: { $0.source == source }) {
                rules[index].destination = destination
                return
            }
            // The pinned sort puts new right-side rules first. Replacing a slot keeps its priority.
            let rule = Rule(mask: mask, source: source, destination: destination)
            if right { rules.insert(rule, at: 0) } else { rules.append(rule) }
        }

        /// The rules in the engine's own words and order.
        var lines: [String] {
            let sides = [("shift", GHOSTTY_MODS_SHIFT, GHOSTTY_MODS_SHIFT_SIDE), ("ctrl", GHOSTTY_MODS_CTRL, GHOSTTY_MODS_CTRL_SIDE),
                         ("alt", GHOSTTY_MODS_ALT, GHOSTTY_MODS_ALT_SIDE), ("super", GHOSTTY_MODS_SUPER, GHOSTTY_MODS_SUPER_SIDE)]
            func name(_ mods: UInt16) -> String {
                guard let side = sides.first(where: { mods & UInt16($0.1) != 0 }) else { return "" }
                return (mods & UInt16(side.2) != 0 ? "right_" : "left_") + side.0
            }
            return rules.map { name($0.source) + "=" + name($0.destination) }
        }

        func apply(_ mods: UInt16) -> UInt16 {
            for rule in rules where mods & rule.mask == rule.source {
                return (mods & ~rule.source) | rule.destination
            }
            return mods
        }
    }
}
