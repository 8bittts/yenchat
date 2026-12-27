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
        guard tag.count == 4, let spelling = ConfigurationFloat.spelling(String(decoding: value, as: UTF8.self)),
              let number = Self.coordinate(spelling) else { throw .invalidValue }
        entries[face, default: []].append(Coordinate(tag: Array(tag), value: number))
    }

    private static func trim(_ input: ArraySlice<UInt8>) -> ArraySlice<UInt8> {
        var result = input
        while result.first == 0x20 || result.first == 0x09 { result.removeFirst() }
        while result.last == 0x20 || result.last == 0x09 { result.removeLast() }
        return result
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
