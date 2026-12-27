extension ConfigurationValues {
    public struct PaletteCommand: Equatable, Sendable {
        /// The value that follows the colon of an action.
        enum Parameter {
            case none, text, float, unsigned, signed, short, cells, write, resize
            case choice([String])
        }

        public let title: Text
        public let description: Text
        /// In the spelling that a key binding takes.
        public let action: Text
    }

    public struct PaletteCommands: Equatable, Sendable, ConfigurationList {
        public private(set) var items: [PaletteCommand] = []

        static let bundled: Self = {
            var commands = Self()
            commands.items = PaletteCommand.defaults
            return commands
        }()

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            if token.elementsEqual("clear".utf8) { items = [] } else { items.append(try PaletteCommand(token)) }
        }
    }

    // Unlike every other list, a key without a value restores the default commands.
    static func set(
        _ value: inout PaletteCommands, _ token: [UInt8]?, _ unset: PaletteCommands
    ) throws(ConfigurationIssue) {
        if let token, !token.isEmpty { try value.update(token) } else { value = .bundled }
    }
}

private extension ConfigurationValues.PaletteCommand {
    init(_ token: [UInt8]) throws(ConfigurationIssue) {
        var fields: [String: [UInt8]] = [:]
        try ConfigurationRecord.read(token) { key, value throws(ConfigurationIssue) in
            switch key {
            case "title", "description": fields[key] = value
            case "action": fields[key] = try Self.canonical(value)
            default: throw .invalidValue
            }
        }
        guard let title = fields["title"], let action = fields["action"] else { throw .invalidValue }
        self.init(title: .init(title), description: .init(fields["description"] ?? []), action: .init(action))
    }

    // The palette reads actions as a tagged union, not as a binding does: a missing parameter has no default.
    static func canonical(_ action: [UInt8]) throws(ConfigurationIssue) -> [UInt8] {
        let colon = action.firstIndex(of: UInt8(ascii: ":")) ?? action.endIndex
        let name = String(decoding: ConfigurationScanner.trim(action[..<colon]), as: UTF8.self)
        let value = Array(action[colon...].dropFirst())
        guard let parameter = parameters[name] else { throw .invalidValue }
        guard let text = try spelling(value, parameter) else { return Array(name.utf8) }
        return Array(name.utf8) + Array(":".utf8) + text
    }

    static func spelling(_ value: [UInt8], _ parameter: Parameter) throws(ConfigurationIssue) -> [UInt8]? {
        let text: String
        switch parameter {
        case .none:
            guard value.isEmpty else { throw .invalidValue }
            return nil
        case .text: return value
        case .float: text = ConfigurationFloat.decimal(try Float(value))
        case .unsigned: text = try number(value, as: UInt.self)
        case .signed: text = try number(value, as: Int.self)
        case .short: text = try number(value, as: Int16.self)
        case .cells: text = try number(value, as: UInt16.self)
        case .choice(let names):
            text = String(decoding: value, as: UTF8.self)
            guard names.contains(text) else { throw .invalidValue }
        case .write:
            text = try pair(value, "action", .choice(["copy", "paste", "open"]),
                            "emit", .choice(["plain", "vt", "html"]))
        case .resize: text = try pair(value, "0", .choice(["up", "down", "left", "right"]), "1", .cells)
        }
        return Array(text.utf8)
    }

    static func number<Value: FixedWidthInteger>(
        _ value: [UInt8], as _: Value.Type
    ) throws(ConfigurationIssue) -> String {
        guard let number: Value = ConfigurationInteger.parse(value) else { throw .invalidValue }
        return String(number)
    }

    static func pair(
        _ value: [UInt8], _ first: String, _ left: Parameter, _ second: String, _ right: Parameter
    ) throws(ConfigurationIssue) -> String {
        var found: [String: [UInt8]] = [:]
        try ConfigurationRecord.read(value) { key, value throws(ConfigurationIssue) in
            guard key == first || key == second else { throw .invalidValue }
            found[key] = try spelling(value, key == first ? left : right)
        }
        guard let left = found[first], let right = found[second] else { throw .invalidValue }
        return String(decoding: left + Array(",".utf8) + right, as: UTF8.self)
    }
}
