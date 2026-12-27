enum ConfigurationFloat {
    static func spelling(_ raw: String) -> String? {
        // Swift accepts embedded NULs, signaling NaNs and NaN payloads. The engine rejects them.
        guard !raw.isEmpty, raw.utf8.allSatisfy({ (0x21...0x7e).contains($0) }) else { return nil }
        let text = raw.lowercased()
        let body = text.dropFirst(text.first == "+" || text.first == "-" ? 1 : 0)
        if body.first?.isLetter == true {
            return body == "nan" || body == "inf" || body == "infinity" ? text : nil
        }
        guard text.contains("_") else { return text }
        let bytes = Array(text.utf8)
        let hex = body.hasPrefix("0x")
        func digit(_ byte: UInt8) -> Bool {
            (0x30...0x39).contains(byte) || (hex && (0x61...0x66).contains(byte))
        }
        for i in bytes.indices where bytes[i] == 0x5f {
            guard i > 0, i + 1 < bytes.count, digit(bytes[i - 1]), digit(bytes[i + 1]) else { return nil }
        }
        return text.filter { $0 != "_" }
    }
}
