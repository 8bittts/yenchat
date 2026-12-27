/// The `name:value,name:"quoted value"` form that some settings share.
enum ConfigurationRecord {
    static func read(
        _ bytes: [UInt8], field: (String, [UInt8]) throws(ConfigurationIssue) -> Void
    ) throws(ConfigurationIssue) {
        var index = 0
        while index < bytes.count {
            let entry = try next(bytes, &index)
            guard let colon = entry.firstIndex(of: UInt8(ascii: ":")) else { throw .invalidValue }
            let key = String(decoding: ConfigurationScanner.trim(entry[..<colon]), as: UTF8.self)
            try field(key, try unquoted(ConfigurationScanner.trim(entry[(colon + 1)...])))
        }
    }

    // A comma inside quotes does not separate. Every escape has to be valid, also outside quotes.
    private static func next(_ bytes: [UInt8], _ index: inout Int) throws(ConfigurationIssue) -> ArraySlice<UInt8> {
        let start = index
        var quoted = false
        while index < bytes.count {
            switch bytes[index] {
            case UInt8(ascii: ",") where !quoted:
                index += 1
                return bytes[start..<(index - 1)]
            case UInt8(ascii: "\\"):
                _ = try escape(bytes[...], &index)
            case let byte:
                if byte == UInt8(ascii: "\"") { quoted.toggle() }
                index += 1
            }
        }
        if quoted { throw .named("UnclosedQuote") }
        return bytes[start...]
    }

    // The engine stops at the first closing quote and drops the rest of the value.
    private static func unquoted(_ value: ArraySlice<UInt8>) throws(ConfigurationIssue) -> [UInt8] {
        guard value.count >= 2, value.first == UInt8(ascii: "\""), value.last == UInt8(ascii: "\"") else {
            return Array(value)
        }
        var index = value.startIndex + 1
        var result: [UInt8] = []
        while index < value.endIndex, value[index] != UInt8(ascii: "\"") {
            guard value[index] == UInt8(ascii: "\\") else {
                result.append(value[index])
                index += 1
                continue
            }
            guard let bytes = try escape(value, &index).bytes else { throw .invalidValue }
            result += bytes
        }
        // The last quote belongs to an escape, so nothing closes the value.
        guard index < value.endIndex else { throw .invalidValue }
        return result
    }

    enum Escape {
        case byte(UInt8), scalar(UInt32)

        var value: UInt32 {
            switch self {
            case .byte(let byte): UInt32(byte)
            case .scalar(let scalar): scalar
            }
        }

        /// Nil for a surrogate, which has no UTF-8 form.
        var bytes: [UInt8]? {
            switch self {
            case .byte(let byte): [byte]
            case .scalar(let scalar): Unicode.Scalar(scalar).map { Array($0.utf8) }
            }
        }
    }

    /// Reads the Zig escape that starts at `index`.
    static func escape(_ bytes: ArraySlice<UInt8>, _ index: inout Int) throws(ConfigurationIssue) -> Escape {
        func next() throws(ConfigurationIssue) -> UInt8 {
            guard index < bytes.endIndex else { throw .named("UnfinishedEscape") }
            defer { index += 1 }
            return bytes[index]
        }
        func digit(_ byte: UInt8) throws(ConfigurationIssue) -> UInt32 {
            guard let digit = Character(Unicode.Scalar(byte)).hexDigitValue, byte < 0x80 else {
                throw .named("IllegalEscape")
            }
            return UInt32(digit)
        }
        index += 1
        switch try next() {
        case UInt8(ascii: "n"): return .byte(0x0a)
        case UInt8(ascii: "r"): return .byte(0x0d)
        case UInt8(ascii: "t"): return .byte(0x09)
        case let byte where "\\'\"".utf8.contains(byte): return .byte(byte)
        case UInt8(ascii: "x"):
            let high = try digit(try next())
            return .byte(UInt8(high * 16 + (try digit(try next()))))
        case UInt8(ascii: "u"):
            guard try next() == UInt8(ascii: "{") else { throw .named("IllegalEscape") }
            var value = try digit(try next())
            while true {
                let byte = try next()
                if byte == UInt8(ascii: "}") { return .scalar(value) }
                value = value * 16 + (try digit(byte))
                guard value <= 0x10ffff else { throw .named("IllegalEscape") }
            }
        default: throw .named("IllegalEscape")
        }
    }
}
