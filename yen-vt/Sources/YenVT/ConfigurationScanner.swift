enum ConfigurationScanner {
    typealias Origin = ConfigurationFile.Origin
    enum Token: Equatable, Sendable {
        case entry(ConfigurationFile.Entry)
        case malformed(origin: Origin, key: [UInt8], value: [UInt8]?)
    }
    enum Status: Equatable, Sendable {
        case endOfFile
        case lineTooLong(Origin)
        case readFailure(Origin)
    }

    /// A nil chunk ends the stream. A thrown read discards only the unfinished line.
    static func scan<Chunk: Collection<UInt8>>(
        source: String, stripBOM: Bool = true, read: () throws -> Chunk?, emit: (Token) -> Void
    ) -> Status {
        var number = 1
        var bytes: [UInt8] = []
        var origin: Origin { Origin(source: source, line: number) }
        var checkBOM = stripBOM
        do {
            while let chunk = try read() {
                for byte in chunk {
                    if byte == 0x0a {
                        if let token = token(bytes[...], origin: origin) { emit(token) }
                        number += 1
                        bytes.removeAll(keepingCapacity: true)
                        checkBOM = false
                        continue
                    }
                    // LineIterator reserves two of its 4096 bytes for "--".
                    guard bytes.count < 4094 else { return .lineTooLong(origin) }
                    bytes.append(byte)
                    if checkBOM && bytes.count == 3 {
                        if bytes == [0xef, 0xbb, 0xbf] { bytes.removeAll(keepingCapacity: true) }
                        checkBOM = false
                    }
                }
            }
        } catch {
            return .readFailure(origin)
        }
        if let token = token(bytes[...], origin: origin) { emit(token) }
        return .endOfFile
    }

    private static func token(_ bytes: ArraySlice<UInt8>, origin: Origin) -> Token? {
        let line = trim(bytes, includingCR: true)
        guard !line.isEmpty, line.first != UInt8(ascii: "#") else { return nil }
        let separator = line.firstIndex(of: UInt8(ascii: "="))
        let key = trim(line[..<(separator ?? line.endIndex)])
        let value = separator.map { index in
            var token = trim(line[(index + 1)...])
            if token.count >= 2, token.first == 0x22, token.last == 0x22 {
                token = token.dropFirst().dropLast()
            }
            return token
        }
        return token(key, value, origin: origin)
    }

    static func token(_ key: ArraySlice<UInt8>, _ value: ArraySlice<UInt8>?, origin: Origin) -> Token {
        let decoded = value.flatMap { String(validating: $0, as: UTF8.self) }
        guard let name = String(validating: key, as: UTF8.self), value == nil || decoded != nil else {
            return .malformed(origin: origin, key: Array(key), value: value.map(Array.init))
        }
        return .entry(.init(origin: origin, key: name, value: decoded))
    }

    static func trim(_ bytes: ArraySlice<UInt8>, includingCR: Bool = false) -> ArraySlice<UInt8> {
        func space(_ byte: UInt8) -> Bool {
            byte == 0x20 || byte == 0x09 || (includingCR && byte == 0x0d)
        }
        var result = bytes
        while let byte = result.first, space(byte) { result = result.dropFirst() }
        while let byte = result.last, space(byte) { result = result.dropLast() }
        return result
    }
}
