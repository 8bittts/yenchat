import Darwin

/// Remembered answers to clipboard questions (src/terminal/kitty/clipboard_grants.zig). The library records an answer
/// only inside its callback and does not tell the password, so it is read from the program's bytes.
/// Owned by the terminal queue.
final class ClipboardPasswords {
    enum Kind { case read, write }
    private struct Grant: Equatable { let kind: Kind, password: [UInt8] }

    private static let introducer = Array("\u{1b}]5522;".utf8)
    private static let headLimit = 4096, grantLimit = 32
    private static let bell: UInt8 = 0x07, cancel: UInt8 = 0x18, substitute: UInt8 = 0x1a, escape: UInt8 = 0x1b
    private static let c1OSC: UInt8 = 0x9d

    private var grants: [Grant] = []
    /// Passwords of the current read, and of the write that is not committed yet.
    private var read: [UInt8]?, write: [UInt8]?
    /// Bytes of the introducer seen so far.
    private var matched = 0
    /// The fields before the payload, while a sequence is open.
    private var head: [UInt8]?
    private var headEnded = false

    /// The password of the request that the library reports now.
    func take(_ kind: Kind) -> [UInt8]? {
        defer { if kind == .write { write = nil } }
        return kind == .read ? read : write
    }

    func isGranted(_ kind: Kind, _ password: [UInt8]) -> Bool { grants.contains(Grant(kind: kind, password: password)) }

    func remember(_ kind: Kind, _ password: [UInt8]) {
        let grant = Grant(kind: kind, password: password)
        guard !grants.contains(grant) else { return }
        if grants.count == Self.grantLimit { grants.removeFirst() }
        grants.append(grant)
    }

    func reset() { grants = [] }

    /// Hand `bytes` to `parse` in pieces that end with a clipboard sequence, so that a callback finds its password here.
    func feed(_ bytes: UnsafeRawBufferPointer, to parse: (UnsafeRawBufferPointer) -> Void) {
        var start = 0, index = 0
        while index < bytes.count {
            if head == nil { index = seek(bytes, from: index) }
            guard head != nil, let end = collect(bytes, from: index) else { break }
            finish(bytes[end])
            parse(UnsafeRawBufferPointer(rebasing: bytes[start...end]))
            // A read ends with its sequence. A later one that hides its password must not take this one.
            read = nil
            start = end + 1
            index = start
        }
        if start < bytes.count { parse(UnsafeRawBufferPointer(rebasing: bytes[start...])) }
    }

    /// The index after the introducer, which opens `head`, or the end. Controls inside a sequence do not count.
    private func seek(_ bytes: UnsafeRawBufferPointer, from start: Int) -> Int {
        var index = start
        while index < bytes.count {
            if matched == 0 {
                guard let next = nextEscape(bytes, from: index) else { return bytes.count }
                index = next
            }
            step(bytes[index])
            index += 1
            if matched == Self.introducer.count {
                matched = 0
                head = []
                headEnded = false
                return index
            }
        }
        return index
    }

    private func nextEscape(_ bytes: UnsafeRawBufferPointer, from index: Int) -> Int? {
        guard let base = bytes.baseAddress else { return nil }
        let found = memchr(base + index, Int32(Self.escape), bytes.count - index).map { base.distance(to: $0) }
        // The parser takes this byte as the start of a sequence that is not found here, and it can begin a write.
        if write != nil, bytes[index..<(found ?? bytes.count)].contains(Self.c1OSC) { write = nil }
        return found
    }

    private func step(_ byte: UInt8) {
        if byte == Self.escape {
            matched = 1
        } else if byte == Self.introducer[matched] {
            matched += 1
        } else if byte >= 0x20 && byte != 0x7f || byte == Self.cancel || byte == Self.substitute
                    || byte == Self.bell && matched > 1 {
            if byte == Self.c1OSC { write = nil }
            matched = 0
        }
    }

    /// The index of the byte that ends the sequence.
    private func collect(_ bytes: UnsafeRawBufferPointer, from start: Int) -> Int? {
        for index in start..<bytes.count {
            let byte = bytes[index]
            switch byte {
            case Self.bell, Self.cancel, Self.substitute, Self.escape: return index
            case UInt8(ascii: ";"): headEnded = true
            case 0x20... where !headEnded && (head?.count ?? 0) <= Self.headLimit: head?.append(byte)
            default: break
            }
        }
        return nil
    }

    private func finish(_ end: UInt8) {
        let head = head ?? []
        self.head = nil
        matched = end == Self.escape ? 1 : 0
        guard end == Self.escape || end == Self.bell else { return }
        var fields: [ArraySlice<UInt8>: ArraySlice<UInt8>] = [:]
        for field in head.split(separator: UInt8(ascii: ":")) {
            guard let equals = field.firstIndex(of: UInt8(ascii: "=")) else { continue }
            fields[field[..<equals]] = field[(equals + 1)...]
        }
        let password = head.count > Self.headLimit ? nil : fields[ArraySlice("pw".utf8)].map(Array.init)
        switch fields[ArraySlice("type".utf8)].map(Array.init) {
        case Array("read".utf8): read = password
        case Array("write".utf8): write = password
        default: break
        }
    }
}
