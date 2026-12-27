/// Why one assignment did not apply.
public enum ConfigurationIssue: Error, Equatable, Sendable {
    case unknownField, valueRequired, invalidValue
    /// An error the engine reports by its name alone, such as MissingUnit.
    case named(String)
    /// A relative path or a home path that does not resolve, with the engine's name for the cause when it is known.
    case path([UInt8], String?)
}

extension ConfigurationValues {
    public struct Diagnostic: Error, Equatable, Sendable, CustomStringConvertible {
        public let origin: ConfigurationFile.Origin?
        public let key: [UInt8]
        public let value: [UInt8]?
        public let issue: ConfigurationIssue

        /// The engine's own words, so an error reads the same after the change of engines.
        public var message: [UInt8] {
            switch issue {
            case .unknownField: return Array("unknown field".utf8)
            case .valueRequired: return Array("value required".utf8) + choices
            case .invalidValue:
                return Array("invalid value \"".utf8) + (value ?? Array("null".utf8)) + Array("\"".utf8) + choices
            case .named(let name): return Array("unknown error error.\(name)".utf8)
            case .path(let path, let name):
                let home = path.starts(with: "~/".utf8)
                let action = home ? "error expanding home directory for path " : "error resolving file path "
                return Array(action.utf8) + path + Array((name.map { ": error.\($0)" } ?? "").utf8)
            }
        }

        public var description: String {
            let place = origin.map { "\($0.source):\($0.line):" } ?? ""
            let separator = key.isEmpty ? " " : ": "
            return place + String(decoding: key, as: UTF8.self) + separator + String(decoding: message, as: UTF8.self)
        }

        private var choices: [UInt8] {
            let names = Key(bytes: key).map(ConfigurationValues.choices) ?? []
            return names.isEmpty ? [] : Array(", valid values are: \(names.joined(separator: ", "))".utf8)
        }
    }
}

extension ConfigurationValues.Key {
    init?(bytes: [UInt8]) {
        guard let name = String(validating: bytes, as: UTF8.self) else { return nil }
        self.init(rawValue: name)
    }
}
