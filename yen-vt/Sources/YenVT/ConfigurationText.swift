extension ConfigurationValues {
    /// The scalars that end a word. The first one is always NUL.
    public struct SelectionWordChars: Equatable, Sendable, ConfigurationScalar {
        public private(set) var scalars: [UInt32] = [0] + " \t'\"│`|:;,()[]{}<>$".unicodeScalars.map(\.value)

        init() {}

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            let bytes = try ConfigurationValues.required(token)
            scalars = [0]
            var index = 0
            while index < bytes.count {
                if bytes[index] == UInt8(ascii: "\\") {
                    do { scalars.append(try ConfigurationRecord.escape(bytes[...], &index).value) }
                    catch { throw .invalidValue }
                    continue
                }
                let end = bytes[(index + 1)...].firstIndex { $0 & 0xc0 != 0x80 } ?? bytes.endIndex
                guard let text = String(validating: bytes[index..<end], as: UTF8.self),
                      let scalar = text.unicodeScalars.first else { throw .invalidValue }
                scalars.append(scalar.value)
                index = end
            }
        }
    }

    /// Fonts for ranges of scalars. A later range wins.
    public struct FontCodepoints: Equatable, Sendable, ConfigurationList {
        public struct Entry: Equatable, Sendable {
            public let range: ClosedRange<UInt32>
            public let family: Text
        }

        public private(set) var items: [Entry] = []

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            let (ranges, value) = try CodepointRanges.split(token)
            guard String(validating: value, as: UTF8.self) != nil else { throw .invalidValue }
            var reader = ranges
            while let range = try reader.next() { items.append(.init(range: range, family: Text(value))) }
        }
    }

    /// Replacements for scalars in copied text.
    public struct ClipboardCodepoints: Equatable, Sendable, ConfigurationList {
        public enum Replacement: Equatable, Sendable { case codepoint(UInt32), text(Text) }
        public struct Entry: Equatable, Sendable {
            public let range: ClosedRange<UInt32>
            public let replacement: Replacement
        }

        public private(set) var items: [Entry] = []

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            let (ranges, value) = try CodepointRanges.split(token)
            let replacement: Replacement
            if value.starts(with: "U+".utf8) {
                replacement = .codepoint(try CodepointRanges.scalar(value.dropFirst(2)))
            } else {
                guard String(validating: value, as: UTF8.self) != nil else { throw .invalidValue }
                replacement = .text(Text(value))
            }
            var reader = ranges
            while let range = try reader.next() { items.append(.init(range: range, replacement: replacement)) }
        }
    }

    /// Reads `U+1234,U+2000-U+20FF`.
    struct CodepointRanges {
        private var rest: ArraySlice<UInt8>

        static func split(_ token: [UInt8]) throws(ConfigurationIssue) -> (Self, ArraySlice<UInt8>) {
            guard let separator = token.firstIndex(of: UInt8(ascii: "=")) else { throw .invalidValue }
            let ranges = Self(rest: ConfigurationScanner.trim(token[..<separator]))
            return (ranges, ConfigurationScanner.trim(token[(separator + 1)...]))
        }

        static func scalar(_ digits: ArraySlice<UInt8>) throws(ConfigurationIssue) -> UInt32 {
            guard let value: UInt32 = ConfigurationInteger.parse(digits, base: 16), value <= 0x1fffff else {
                throw .invalidValue
            }
            return value
        }

        mutating func next() throws(ConfigurationIssue) -> ClosedRange<UInt32>? {
            if rest.isEmpty { return nil }
            let start = try codepoint()
            if rest.isEmpty { return start...start }
            skipSpace()
            let mark = rest.popFirst()
            skipSpace()
            guard !rest.isEmpty, mark == UInt8(ascii: ",") || mark == UInt8(ascii: "-") else { throw .invalidValue }
            if mark == UInt8(ascii: ",") { return start...start }
            let end = try codepoint()
            skipSpace()
            guard rest.isEmpty || rest.popFirst() == UInt8(ascii: ","), start <= end else { throw .invalidValue }
            skipSpace()
            return start...end
        }

        private mutating func codepoint() throws(ConfigurationIssue) -> UInt32 {
            guard rest.starts(with: "U+".utf8) else { throw .invalidValue }
            let digits = rest.dropFirst(2).prefix { Character(Unicode.Scalar($0)).isHexDigit }
            rest = rest[digits.endIndex...]
            return try Self.scalar(digits)
        }

        private mutating func skipSpace() {
            rest = rest.drop { $0 == 0x20 || $0 == 0x09 }
        }
    }

    /// The engine finds web links with one rule of its own, which a file can only remove.
    public struct Links: Equatable, Sendable {
        public internal(set) var matchesURLs = false
    }

    static func set(_ value: inout Links, _ token: [UInt8]?, _ unset: Links) throws(ConfigurationIssue) {
        guard token?.isEmpty == true else { throw .named("NotImplemented") }
        value = unset
    }
}
