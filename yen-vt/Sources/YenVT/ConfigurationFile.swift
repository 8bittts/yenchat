public struct ConfigurationFile: Sendable {
    public struct Origin: Equatable, Sendable {
        public let source: String
        public let line: Int
    }

    public struct Entry: Equatable, Sendable {
        public let origin: Origin
        public let key: String
        public let value: String?
    }

    public struct Diagnostic: Equatable, Sendable {
        public enum Issue: Equatable, Sendable {
            case optionAsAlt(OptionAsAltSetting.Diagnostic)
            case fontFeatureValueRequired
            case lineTooLong
        }

        public let origin: Origin
        public let issue: Issue
    }

    /// Ordered tokens include undecoded settings and invalid assignments.
    /// Diagnostics cover only line length and the typed settings decoded here.
    public private(set) var entries: [Entry] = []
    public private(set) var diagnostics: [Diagnostic] = []
    public private(set) var fontFeatures = FontFeatureSetting()
    public private(set) var optionAsAlt = OptionAsAltSetting()

    /// The source is a label. No paths are opened, including config-file values.
    public init(_ text: String, source: String) {
        let bom = text.utf8.starts(with: [0xef, 0xbb, 0xbf]) ? 3 : 0
        var line: [UInt8] = []
        var number = 1
        for byte in text.utf8.dropFirst(bom) {
            if byte == 0x0a {
                consume(line[...], origin: Origin(source: source, line: number))
                number += 1
                line.removeAll(keepingCapacity: true)
            } else if line.count == 4094 {
                // The engine's 4096-byte LineIterator reserves two bytes for "--".
                diagnostics.append(Diagnostic(origin: Origin(source: source, line: number), issue: .lineTooLong))
                return
            } else {
                line.append(byte)
            }
        }
        consume(line[...], origin: Origin(source: source, line: number))
    }

    private mutating func consume(_ bytes: ArraySlice<UInt8>, origin: Origin) {
        let line = Self.trim(bytes, includingCR: true)
        guard !line.isEmpty, line.first != UInt8(ascii: "#") else { return }
        let separator = line.firstIndex(of: UInt8(ascii: "="))
        let key = Self.trim(line[..<(separator ?? line.endIndex)])
        let value = separator.map { index in
            var token = Self.trim(line[(index + 1)...])
            if token.count >= 2, token.first == 0x22, token.last == 0x22 {
                token = token.dropFirst().dropLast()
            }
            return String(decoding: token, as: UTF8.self)
        }
        let entry = Entry(origin: origin, key: String(decoding: key, as: UTF8.self), value: value)
        entries.append(entry)
        switch entry.key {
        case "font-feature":
            guard let value else {
                diagnostics.append(Diagnostic(origin: origin, issue: .fontFeatureValueRequired))
                return
            }
            fontFeatures.assign(value)
        case "macos-option-as-alt":
            do {
                try optionAsAlt.assign(entry.value)
            } catch {
                diagnostics.append(Diagnostic(origin: origin, issue: .optionAsAlt(error)))
            }
        default: break
        }
    }

    private static func trim(_ bytes: ArraySlice<UInt8>, includingCR: Bool = false) -> ArraySlice<UInt8> {
        func space(_ byte: UInt8) -> Bool {
            byte == 0x20 || byte == 0x09 || (includingCR && byte == 0x0d)
        }
        var result = bytes
        while let byte = result.first, space(byte) { result = result.dropFirst() }
        while let byte = result.last, space(byte) { result = result.dropLast() }
        return result
    }
}
