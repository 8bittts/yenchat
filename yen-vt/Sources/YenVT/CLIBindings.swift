import GhosttyVt

/// The key bindings as the engine lists them: in the order of its map, which moves the last entry into the place
/// of a removed one.
struct CLIBindings: Sendable {
    private struct Leaf: Sendable {
        let flags: Set<BindingDeclaration.Flag>
        var actions: [String]
    }

    private enum Node: Sendable { case leader(Map), leaf(Leaf) }

    private struct Map: Sendable {
        var entries: [(trigger: BindingTrigger, name: String, node: Node)] = []

        func index(_ trigger: BindingTrigger) -> Int? { entries.firstIndex { $0.trigger == trigger } }

        mutating func remove(_ trigger: BindingTrigger) {
            guard let index = index(trigger) else { return }
            entries.swapAt(index, entries.count - 1)
            entries.removeLast()
        }

        mutating func put(_ step: BindingTrigger.Parsed, _ node: Node) {
            if let index = index(step.trigger) {
                entries[index].node = node
            } else {
                entries.append((step.trigger, step.trigger.name(step.spelling), node))
            }
        }

        /// Puts the leaf, or removes the binding without one. True when the leader above is now empty.
        mutating func apply(_ path: ArraySlice<BindingTrigger.Parsed>, _ leaf: Leaf?) -> Bool {
            guard let step = path.first else { return false }
            if path.count == 1 {
                if let leaf { put(step, .leaf(leaf)) } else { remove(step.trigger) }
                return leaf == nil && entries.isEmpty
            }
            let old = index(step.trigger).map { entries[$0].node }
            if case .leader(var map) = old {
                let emptied = map.apply(path.dropFirst(), leaf)
                put(step, .leader(map))
                guard emptied else { return false }
                remove(step.trigger)
                return entries.isEmpty
            }
            remove(step.trigger)
            var map = Map()
            _ = map.apply(path.dropFirst(), leaf)
            // Without a leader an unbound sequence of two keys gives the first key its action again, at the end.
            guard leaf == nil && path.count == 2 else {
                put(step, .leader(map))
                return false
            }
            if let old { put(step, old) }
            return false
        }

        mutating func chain(_ path: ArraySlice<BindingTrigger.Parsed>, _ action: String) {
            guard let step = path.first, let index = index(step.trigger) else { return }
            switch entries[index].node {
            case .leaf(var leaf):
                leaf.actions.append(action)
                entries[index].node = .leaf(leaf)
            case .leader(var map):
                map.chain(path.dropFirst(), action)
                entries[index].node = .leader(map)
            }
        }

        var rows: [Row] {
            entries.flatMap { entry -> [Row] in
                let step = Step(entry.trigger, name: entry.name)
                switch entry.node {
                case .leader(let map): return map.rows.map { Row(chord: [step] + $0.chord, actions: $0.actions) }
                case .leaf(let leaf): return [Row(chord: [step], actions: leaf.actions.map(Shown.text))]
                }
            }
        }

        func lines(_ prefix: String, flags: Bool) -> [String] {
            entries.flatMap { entry -> [String] in
                switch entry.node {
                case .leader(let map): return map.lines(prefix + entry.name + ">", flags: flags)
                case .leaf(let leaf):
                    let shown = flags ? leaf.flags.map(\.rawValue).sorted().map { $0 + ":" }.joined() : ""
                    return ["\(shown)\(prefix)\(entry.name)=\(leaf.actions[0])"]
                        + leaf.actions.dropFirst().map { "chain=" + $0 }
                }
            }
        }
    }

    private let root: Map
    private let tables: [(name: String, map: Map)]

    init(_ bindings: ConfigurationBindings) {
        root = Self.map(bindings.root)
        tables = bindings.tableNames.map { name in
            (Shown.latin(name) + "/", bindings.table(named: name).map(Self.map) ?? Map())
        }
    }

    private static func map(_ table: BindingTable) -> Map {
        var map = Map()
        var last: [BindingTrigger.Parsed] = []
        for declaration in table.log {
            let action = declaration.action
            switch declaration.target {
            case .chain: map.chain(last[...], action.shown)
            case .triggers(let path):
                last = path
                let leaf = Leaf(flags: declaration.flags, actions: [action.shown])
                _ = map.apply(path[...], action.name == "unbind" ? nil : leaf)
            }
        }
        return map
    }

    var isEmpty: Bool { root.entries.isEmpty && tables.isEmpty }
    var lines: [String] { isEmpty ? [""] : groups.flatMap(\.self) + tableLines }
    /// The lines of each key in the root.
    var groups: [[String]] { root.entries.map { Map(entries: [$0]).lines("", flags: false) } }
    var tableLines: [String] { tables.flatMap { $0.map.lines($0.name, flags: false) } }

    /// One line of the list on a terminal.
    struct Row: Sendable {
        var table = ""
        var chord: [Step]
        let actions: [String]
    }

    struct Step: Sendable {
        let mods: UInt16
        let key: String
        /// The place among the keys: a character by its number, and `catch_all` last.
        let order: Int

        init(_ trigger: BindingTrigger, name: String) {
            mods = trigger.mods
            key = ["super+", "ctrl+", "alt+", "shift+"].reduce(Shown.text(name)) { rest, held in
                rest.hasPrefix(held) ? String(rest.dropFirst(held.count)) : rest
            }
            order = trigger.physicalKey.map(Int.init)
                ?? (key == "catch_all" ? .max : Int(key.unicodeScalars.first?.value ?? 0))
        }
    }

    /// The root before the tables, and then the longest chord and the most modifiers first.
    var rows: [Row] {
        let all = root.rows + tables.flatMap { table in
            table.map.rows.map { Row(table: Shown.text(String(table.name.dropLast())), chord: $0.chord, actions: $0.actions) }
        }
        let held = GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_CTRL | GHOSTTY_MODS_ALT | GHOSTTY_MODS_SUPER
        let places = all.enumerated().map { index, row in
            let count = row.chord.reduce(0) { $0 + ($1.mods & UInt16(held)).nonzeroBitCount }
            return [-row.chord.count, -count] + row.chord.map { -Int($0.mods) } + row.chord.map(\.order) + [index]
        }
        return all.indices.sorted { left, right in
            guard all[left].table == all[right].table else {
                return all[left].table.utf8.lexicographicallyPrecedes(all[right].table.utf8)
            }
            return places[left].lexicographicallyPrecedes(places[right])
        }.map { all[$0] }
    }

    /// Equal for the same bindings in another order. The engine compares the flags, which it does not print.
    var identity: [String] {
        ([(name: "", map: root)] + tables).map { name, map in
            name + map.entries.map { Map(entries: [$0]).lines("", flags: true).sorted().joined(separator: "\n") }
                .sorted().joined(separator: "\n")
        }.sorted()
    }
}

extension BindingTrigger {
    private static let keyNames = Dictionary(uniqueKeysWithValues: physicalKeys.map { ($1.rawValue, $0) })

    /// The engine's spelling: its order of the modifiers and its own name of the key.
    func name(_ spelling: String) -> String {
        var held: Set<String> = []
        var key = "unidentified"
        // The engine stops after the last separator: `ctrl+` has no key, and `ctrl++` has the sign.
        let parts = spelling.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        for part in parts.last == "" ? parts.dropLast() : parts[...] {
            switch part {
            case "super", "cmd", "command": held.insert("super")
            case "ctrl", "control": held.insert("ctrl")
            case "alt", "opt", "option": held.insert("alt")
            case "shift", "caps_lock", "num_lock": held.insert(part)
            // Two signs in a row are the key and the separator before it.
            default: key = part.isEmpty ? "+" : part
            }
        }
        let mods = ["super", "ctrl", "alt", "shift"].filter(held.contains).map { $0 + "+" }.joined()
        return mods + Shown.latin(Self.keyName(key).utf8)
    }

    private static func keyName(_ key: String) -> String {
        guard key.unicodeScalars.count > 1, key != "catch_all" else { return key }
        if let scalar = characterNames[key] { return String(scalar) }
        let prefix = "physical:"
        let legacy = key.hasPrefix(prefix) ? String(key.dropFirst(prefix.count)) : key
        return (physicalKey(key) ?? legacyKeys[legacy]).flatMap { keyNames[$0.rawValue] } ?? key
    }
}

extension BindingDeclaration.Action {
    private static let defaults = [
        "copy_to_clipboard": "mixed", "new_split": "auto", "open_config": "os_open", "close_tab": "this"
    ]

    /// The action with its parameter as the engine writes it back.
    var shown: String {
        guard let parameter else { return name + (Self.defaults[name].map { ":" + $0 } ?? "") }
        return name + ":" + Shown.latin(Self.normalized(parameter, of: name))
    }

    private static func normalized(_ bytes: [UInt8], of name: String) -> [UInt8] {
        let text = String(decoding: bytes, as: UTF8.self)
        switch name {
        case "goto_split": return Array((["top": "up", "bottom": "down"][text] ?? text).utf8)
        case "write_screen_file", "write_scrollback_file", "write_selection_file":
            return bytes.contains(UInt8(ascii: ",")) ? bytes : bytes + Array(",plain".utf8)
        case "goto_tab", "scroll_to_row", "move_tab", "scroll_page_lines", "jump_to_prompt":
            return Array(integer(text).utf8)
        case "resize_split":
            return Array(text.split(separator: ",").map { integer(String($0)) }.joined(separator: ",").utf8)
        case "increase_font_size", "decrease_font_size", "set_font_size", "scroll_page_fractional":
            let number = ConfigurationFloat.spelling(text).flatMap(Float.init)
            return number.map { Array(ConfigurationFloat.decimal($0).utf8) } ?? bytes
        default: return bytes
        }
    }

    private static func integer(_ text: String) -> String {
        let digits = text.filter { $0 != "_" }
        return Int(digits).map { String($0) } ?? UInt(digits).map { String($0) } ?? text
    }
}
