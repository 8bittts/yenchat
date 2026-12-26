public struct FontFeatureSetting: Sendable {
    public struct Feature: Sendable, Equatable {
        /// The pinned shaper counts four bytes, which need not be four Unicode scalars.
        public let tag: [UInt8]
        public let value: UInt32
    }

    private var configured: [Feature] = []

    /// The shaper prepends its defaults without collapsing repeated tags.
    public func resolved(includingDefaults: Bool = true) -> [Feature] {
        guard includingDefaults else { return configured }
        return [Feature(tag: Array("liga".utf8), value: 1)] + configured
    }

    mutating func assign(_ value: String) {
        if value.isEmpty {
            configured.removeAll(keepingCapacity: true)
            return
        }
        for item in value.utf8.split(separator: UInt8(ascii: ",")) {
            if let feature = Self.parse(item) { configured.append(feature) }
        }
    }

    private static func parse(_ item: Substring.UTF8View) -> Feature? {
        var bytes = item.drop(while: isSpace)
        let sign = bytes.first
        let prefixed = sign == UInt8(ascii: "+") || sign == UInt8(ascii: "-")
        if prefixed { bytes = bytes.dropFirst() }
        var tag: [UInt8] = []
        while tag.count < 4 {
            guard let byte = bytes.popFirst() else { return nil }
            if !isQuote(byte) { tag.append(byte) }
        }
        let parameter = bytes.drop { isSpace($0) || isQuote($0) || (!prefixed && $0 == UInt8(ascii: "=")) }
        if parameter.isEmpty {
            return Feature(tag: tag, value: sign == UInt8(ascii: "-") ? 0 : 1)
        }
        guard !prefixed, let value = parameterValue(parameter) else { return nil }
        return Feature(tag: tag, value: value)
    }

    private static func parameterValue(_ bytes: Substring.UTF8View) -> UInt32? {
        // Feature.fromReader accepts trailing spaces after keywords but not integers.
        if bytes.allSatisfy({ (48...57).contains($0) }) {
            return UInt32(String(decoding: bytes, as: UTF8.self))
        }
        let word = bytes.prefix(while: { !isSpace($0) })
        guard bytes.dropFirst(word.count).allSatisfy(isSpace) else { return nil }
        switch String(decoding: word, as: UTF8.self).lowercased() {
        case "on": return 1
        case "off": return 0
        default: return nil
        }
    }

    private static func isSpace(_ byte: UInt8) -> Bool { byte == 0x20 || byte == 0x09 }
    private static func isQuote(_ byte: UInt8) -> Bool { byte == 0x22 || byte == 0x27 }
}
