/// A value that each assignment replaces.
protocol ConfigurationScalar: Sendable {
    init(_ token: [UInt8]?) throws(ConfigurationIssue)
}

/// A value that a repeated key extends. Entries that apply before an error in the same assignment stay.
protocol ConfigurationList: Sendable {
    mutating func update(_ token: [UInt8]) throws(ConfigurationIssue)
}

extension ConfigurationValues {
    // An empty value restores the field's own default before any parser sees it.
    static func set<Value: ConfigurationScalar>(
        _ value: inout Value, _ token: [UInt8]?, _ unset: Value
    ) throws(ConfigurationIssue) {
        value = token?.isEmpty == true ? unset : try Value(token)
    }

    static func set<Value: ConfigurationScalar>(
        _ value: inout Value?, _ token: [UInt8]?, _ unset: Value?
    ) throws(ConfigurationIssue) {
        value = token?.isEmpty == true ? unset : try Value(token)
    }

    static func set<Value: ConfigurationList>(
        _ value: inout Value, _ token: [UInt8]?, _ unset: Value
    ) throws(ConfigurationIssue) {
        let token = try required(token)
        if token.isEmpty { value = unset } else { try value.update(token) }
    }

    static func required(_ token: [UInt8]?) throws(ConfigurationIssue) -> [UInt8] {
        guard let token else { throw .valueRequired }
        return token
    }
}

/// Text the engine keeps as bytes, so a name or a command need not be UTF-8.
public struct ConfigurationText: Hashable, Sendable, ExpressibleByStringLiteral, ConfigurationScalar {
    public let bytes: [UInt8]

    /// The text up to the first NUL, as the engine's C strings end there.
    public var string: String { String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self) }

    init(_ bytes: some Sequence<UInt8>) { self.bytes = Array(bytes) }
    public init(stringLiteral value: String) { self.init(value.utf8) }
    init(_ token: [UInt8]?) throws(ConfigurationIssue) { bytes = try ConfigurationValues.required(token) }
}

extension ConfigurationValues {
    public typealias Text = ConfigurationText
}

extension Bool: ConfigurationScalar {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        switch token.map({ String(decoding: $0, as: UTF8.self) }) {
        case nil, "1", "t", "T", "true": self = true
        case "0", "f", "F", "false": self = false
        default: throw .invalidValue
        }
    }
}

enum ConfigurationInteger {
    /// Base 0 reads a 0b, 0o or 0x prefix. Single and repeated underscores can separate digits, but not end them.
    static func parse<Value: FixedWidthInteger>(_ bytes: some Collection<UInt8>, base: Int = 0) -> Value? {
        var digits = String(decoding: bytes, as: UTF8.self).lowercased()[...]
        let negative = digits.first == "-"
        if negative || digits.first == "+" { digits.removeFirst() }
        var radix = base == 0 ? 10 : base
        if base == 0, digits.utf8.count > 2, let found = ["0b": 2, "0o": 8, "0x": 16][digits.prefix(2)] {
            radix = found
            digits.removeFirst(2)
        }
        guard let first = digits.first, let last = digits.last, first != "_", last != "_" else { return nil }
        let plain = digits.filter { $0 != "_" }
        guard plain.first != "+", plain.first != "-", let magnitude = Int128(plain, radix: radix) else { return nil }
        return Value(exactly: negative ? -magnitude : magnitude)
    }
}

extension ConfigurationScalar where Self: FixedWidthInteger {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        guard let value: Self = ConfigurationInteger.parse(try ConfigurationValues.required(token)) else {
            throw .invalidValue
        }
        self = value
    }
}

extension UInt8: ConfigurationScalar {}
extension UInt32: ConfigurationScalar {}
extension UInt64: ConfigurationScalar {}
extension Int16: ConfigurationScalar {}

extension ConfigurationFloat {
    static func parse<Value: LosslessStringConvertible>(_ bytes: some Collection<UInt8>) -> Value? {
        spelling(String(decoding: bytes, as: UTF8.self)).flatMap(Value.init)
    }

    /// The shortest decimal that reads back as the same number, without an exponent.
    static func decimal<Value: BinaryFloatingPoint & LosslessStringConvertible>(_ value: Value) -> String {
        let text = String(value)
        guard let mark = text.firstIndex(of: "e"), let exponent = Int(text[text.index(after: mark)...]) else {
            return text.hasSuffix(".0") ? String(text.dropLast(2)) : text
        }
        let sign = text.hasPrefix("-") ? "-" : ""
        let parts = text[..<mark].drop { $0 == "-" }.split(separator: ".")
        let digits = parts.joined()
        let point = parts[0].count + exponent
        if point <= 0 { return sign + "0." + String(repeating: "0", count: -point) + digits }
        return sign + digits.padding(toLength: point, withPad: "0", startingAt: 0)
    }
}

extension ConfigurationScalar where Self: BinaryFloatingPoint & LosslessStringConvertible {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        guard let value: Self = ConfigurationFloat.parse(try ConfigurationValues.required(token)) else {
            throw .invalidValue
        }
        self = value
    }
}

extension Float: ConfigurationScalar {}
extension Double: ConfigurationScalar {}

/// A fixed set of names.
protocol ConfigurationNames: RawRepresentable<String>, CaseIterable, ConfigurationScalar {}

extension ConfigurationNames {
    static var names: [String] { allCases.map(\.rawValue) }

    static func named(_ token: [UInt8]) -> Self? {
        String(validating: token, as: UTF8.self).flatMap(Self.init(rawValue:))
    }
}

protocol ConfigurationChoice: ConfigurationNames {}

extension ConfigurationChoice {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        guard let value = Self.named(try ConfigurationValues.required(token)) else { throw .invalidValue }
        self = value
    }
}

/// Named switches. The bits match the engine's packed struct. Names the value omits keep the type's default.
protocol ConfigurationFlags: OptionSet, ConfigurationScalar where RawValue == UInt32 {
    static var names: [String] { get }
    static var initial: Self { get }
}

extension ConfigurationFlags {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        let token = try ConfigurationValues.required(token)
        if let all = try? Bool(token) {
            self.init(rawValue: all ? 1 << UInt32(Self.names.count) - 1 : 0)
            return
        }
        var bits = Self.initial.rawValue
        for part in token.split(separator: UInt8(ascii: ","), omittingEmptySubsequences: false) {
            let name = String(decoding: ConfigurationScanner.trim(part), as: UTF8.self)
            let off = name.hasPrefix("no-")
            guard let index = Self.names.firstIndex(of: off ? String(name.dropFirst(3)) : name) else {
                throw .invalidValue
            }
            if off { bits &= ~(1 << UInt32(index)) } else { bits |= 1 << UInt32(index) }
        }
        self.init(rawValue: bits)
    }
}
