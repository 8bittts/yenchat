/// What a new pane runs, where it starts and what it receives.
extension ConfigurationValues {
    public enum Command: Equatable, Sendable, ConfigurationScalar {
        case direct([Text]), shell(Text)

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            let line = Self.trim(try ConfigurationValues.required(token)[...])
            let direct = line.starts(with: "direct:".utf8)
            let shell = line.starts(with: "shell:".utf8)
            let body = line.dropFirst(direct ? 7 : shell ? 6 : 0)
            guard !body.isEmpty else { throw .valueRequired }
            self = direct ? .direct(body.split(separator: 0x20).map { Text($0) }) : .shell(Text(Self.trim(body)))
        }

        private static func trim(_ bytes: ArraySlice<UInt8>) -> ArraySlice<UInt8> {
            let start = bytes.drop { $0 == 0x20 }
            return start.prefix(through: start.lastIndex { $0 != 0x20 } ?? start.startIndex - 1)
        }
    }

    public enum WorkingDirectory: Equatable, Sendable, ConfigurationScalar {
        case home, inherit, path(Text)

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            var path = ConfigurationValues.trimWhitespace(try ConfigurationValues.required(token)[...])
            guard !path.isEmpty else { throw .valueRequired }
            if path.count >= 2, path.first == UInt8(ascii: "\""), path.last == UInt8(ascii: "\"") {
                path = path.dropFirst().dropLast()
            }
            self = switch String(decoding: path, as: UTF8.self) {
            case "home": .home
            case "inherit": .inherit
            default: .path(Text(path))
            }
        }
    }

    /// Environment variables in the order the file first names them.
    public struct Variables: Equatable, Sendable, ConfigurationList {
        public struct Variable: Equatable, Sendable {
            public let name: Text
            public internal(set) var value: Text
        }

        /// A variable that was taken out leaves a gap, so each line costs the same.
        private var slots: [Variable?] = []
        private var places: [Text: Int] = [:]

        public var items: [Variable] { slots.compactMap(\.self) }

        public static func == (left: Self, right: Self) -> Bool { left.items == right.items }

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            guard let separator = token.firstIndex(of: UInt8(ascii: "=")) else { throw .valueRequired }
            let name = Text(ConfigurationValues.trimWhitespace(token[..<separator]))
            let value = Text(ConfigurationValues.trimWhitespace(token[(separator + 1)...]))
            if value.bytes.isEmpty {
                if let place = places.removeValue(forKey: name) { slots[place] = nil }
            } else if let place = places[name] {
                slots[place]?.value = value
            } else {
                places[name] = slots.count
                slots.append(.init(name: name, value: value))
            }
        }
    }

    /// Text or files that a new pane receives before the user types.
    public struct Inputs: Equatable, Sendable, ConfigurationList {
        public enum Source: Equatable, Sendable {
            /// The values keep their escapes. Use `decoded` for the bytes to send or the path to open.
            case raw(Text), path(Text)

            public var decoded: [UInt8] {
                switch self {
                case .raw(let text), .path(let text): (try? Inputs.decode(text.bytes)) ?? text.bytes
                }
            }
        }

        public private(set) var items: [Source] = []

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            _ = try Self.decode(token)
            let colon = token.firstIndex(of: UInt8(ascii: ":")) ?? token.endIndex
            let body = Text(token[colon...].dropFirst())
            let source: Source = switch String(decoding: ConfigurationScanner.trim(token[..<colon]), as: UTF8.self) {
            case "raw": .raw(body)
            case "path": .path(body)
            default: .raw(Text(token))
            }
            items.append(source)
        }

        private static func decode(_ token: [UInt8]) throws(ConfigurationIssue) -> [UInt8] {
            var result: [UInt8] = []
            var index = 0
            while index < token.count {
                guard token[index] == UInt8(ascii: "\\") else {
                    result.append(token[index])
                    index += 1
                    continue
                }
                let escape: ConfigurationRecord.Escape
                do { escape = try ConfigurationRecord.escape(token[...], &index) }
                catch { throw .named("InvalidString") }
                guard let bytes = escape.bytes else { throw .named("Utf8CannotEncodeSurrogateHalf") }
                result += bytes
            }
            return result
        }
    }

    static func trimWhitespace(_ bytes: ArraySlice<UInt8>) -> ArraySlice<UInt8> {
        func space(_ byte: UInt8) -> Bool { byte == 0x20 || (0x09...0x0d).contains(byte) }
        let start = bytes.drop(while: space)
        return start.prefix(through: start.lastIndex { !space($0) } ?? start.startIndex - 1)
    }
}
