public struct FontVariationSetting: Sendable {
    public enum Face: String, CaseIterable, Sendable {
        case regular = "font-variation"
        case bold = "font-variation-bold"
        case italic = "font-variation-italic"
        case boldItalic = "font-variation-bold-italic"
    }

    public struct Coordinate: Sendable {
        public let tag: [UInt8]
        public let value: Double
    }

    public enum Diagnostic: Error, Equatable {
        case valueRequired
        case invalidValue
    }

    private var entries: [Face: [Coordinate]] = [:]

    public subscript(_ face: Face) -> [Coordinate] { entries[face] ?? [] }

    mutating func assign(_ token: [UInt8]?, to face: Face) throws(Diagnostic) {
        guard let token else { throw .valueRequired }
        if token.isEmpty {
            entries[face] = nil
            return
        }
        guard let separator = token.firstIndex(of: 0x3d) else { throw .invalidValue }
        let tag = Self.trim(token[..<separator])
        let value = Self.trim(token[(separator + 1)...])
        guard tag.count == 4, let number = Self.parse(value) else { throw .invalidValue }
        entries[face, default: []].append(Coordinate(tag: Array(tag), value: number))
    }

    private static func trim(_ input: ArraySlice<UInt8>) -> ArraySlice<UInt8> {
        var result = input
        while result.first == 0x20 || result.first == 0x09 { result.removeFirst() }
        while result.last == 0x20 || result.last == 0x09 { result.removeLast() }
        return result
    }

    private static func parse(_ value: ArraySlice<UInt8>) -> Double? {
        // Swift accepts embedded NULs and NaN payloads. The engine rejects both.
        guard !value.isEmpty, value.allSatisfy({ (0x21...0x7e).contains($0) && $0 != 0x28 }) else { return nil }
        let text = String(decoding: value, as: UTF8.self).lowercased()
        if !text.contains("_") { return coordinate(text) }
        let bytes = Array(text.utf8)
        let unsigned = bytes.dropFirst(bytes.first == 0x2b || bytes.first == 0x2d ? 1 : 0)
        let hex = unsigned.starts(with: "0x".utf8)
        func digit(_ byte: UInt8) -> Bool {
            (0x30...0x39).contains(byte) || (hex && (0x61...0x66).contains(byte))
        }
        for i in bytes.indices where bytes[i] == 0x5f {
            guard i > 0, i + 1 < bytes.count, digit(bytes[i - 1]), digit(bytes[i + 1]) else { return nil }
        }
        return coordinate(text.filter { $0 != "_" })
    }

    private static func coordinate(_ text: String) -> Double? {
        guard let parsed = Double(text) else { return nil }
        let unsigned = text.drop(while: { $0 == "+" || $0 == "-" })
        guard unsigned.hasPrefix("0x"), unsigned.utf8.count > 18 else { return parsed }
        var chars = Array(text)
        let start = chars[0] == "0" ? 2 : 3
        let digits = chars.indices.dropFirst(start).prefix { chars[$0] != "p" }
            .filter { chars[$0] != "." }.drop { chars[$0] == "0" }
        guard digits.count > 16, let last = digits.last else { return parsed }

        // For long hex literals Zig keeps a prefix of at least 10^15 and sets a sticky bit.
        // A final 1 preserves that bit below the rounding position without changing the exponent.
        var prefix = 0
        for i in digits {
            if prefix >= 1_000_000_000_000_000 {
                chars[i] = "0"
            } else {
                guard let digit = chars[i].hexDigitValue else { return nil }
                prefix = prefix * 16 + digit
            }
        }
        chars[last] = "1"
        return Double(String(chars))
    }
}
