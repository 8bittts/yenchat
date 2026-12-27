import Darwin

/// The folder in a report from a shell, as the reference reads it (src/termio/stream_handler.zig reportPwd):
/// nil unless it is an address of this Mac. A shell on another computer reports its own folders.
func reportedFolder(_ address: String) -> String? {
    let bytes = Array(address.utf8)
    guard let colon = bytes.firstIndex(of: UInt8(ascii: ":")),
          bytes[(colon + 1)...].starts(with: Array("//".utf8)) else { return nil }
    let rest = bytes[(colon + 3)...]
    let slash = rest.firstIndex(of: UInt8(ascii: "/")) ?? rest.endIndex
    guard isThisMac(percentDecoded(rest[..<slash])) else { return nil }
    switch bytes[..<colon] {
    case Array("kitty-shell-cwd".utf8)[...]:
        return String(decoding: rest[slash...], as: UTF8.self)
    case Array("file".utf8)[...]:
        let path = rest[slash...].prefix { $0 != UInt8(ascii: "?") && $0 != UInt8(ascii: "#") }
        return String(decoding: percentDecoded(path), as: UTF8.self)
    default: return nil
    }
}

private func isThisMac(_ host: [UInt8]) -> Bool {
    if host == Array("localhost".utf8) { return true }
    var name = [CChar](repeating: 0, count: Int(MAXHOSTNAMELEN))
    guard gethostname(&name, name.count - 1) == 0 else { return false }
    return host == name.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
}

/// Decode by bytes: a file name need not be UTF-8, and a malformed escape stays as it is.
private func percentDecoded(_ text: ArraySlice<UInt8>) -> [UInt8] {
    var result: [UInt8] = []
    var rest = text
    while let byte = rest.popFirst() {
        let digits = rest.prefix(2).compactMap { Character(UnicodeScalar($0)).hexDigitValue }
        if byte == UInt8(ascii: "%"), digits.count == 2 {
            result.append(UInt8(digits[0] * 16 + digits[1]))
            rest = rest.dropFirst(2)
        } else {
            result.append(byte)
        }
    }
    return result
}
