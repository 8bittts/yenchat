import Foundation
import GhosttyVt

/// Remembered answers to clipboard questions (src/terminal/kitty/clipboard_grants.zig). The library records an answer
/// only inside its callback and does not tell the password, so it is read from the program's bytes.
/// Where the library could read a request differently, there is no password and the person is asked.
/// Owned by the terminal queue.
final class ClipboardPasswords {
    enum Kind { case read, write }
    private struct Grant: Equatable { let kind: Kind, password: [UInt8] }

    private static let command = Array("5522;".utf8)
    private static let headLimit = 4096, grantLimit = 32
    private static let bell: UInt8 = 0x07, cancel: UInt8 = 0x18, substitute: UInt8 = 0x1a, escape: UInt8 = 0x1b

    private var grants: [Grant] = []
    /// Passwords of the current read, and of the write that is not committed yet.
    private var read: [UInt8]?, write: [UInt8]?
    /// The command and its fields, while an OSC sequence is open that can be a clipboard request.
    private var head: [UInt8]?
    private var headEnded = false, hasPayload = false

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

    /// Give `bytes` to the terminal. Its own parser tells where a sequence starts, and a password counts only while
    /// the terminal takes the byte that ends the sequence.
    func feed(_ bytes: UnsafeRawBufferPointer, to terminal: GhosttyTerminal) {
        let bytes = bytes.bindMemory(to: UInt8.self)
        var start = 0
        while start < bytes.count {
            let end = head == nil ? nil : collect(bytes[start...])
            guard head != nil else {
                start += advance(terminal, bytes[start...])
                continue
            }
            ghostty_terminal_vt_write(terminal, bytes.baseAddress! + start, (end ?? bytes.count) - start)
            guard let end else { return }
            finish(bytes[end])
            ghostty_terminal_vt_write(terminal, bytes.baseAddress! + end, 1)
            read = nil
            start = end + 1
        }
    }

    /// Write up to the start of the next OSC sequence, and return how many bytes that took.
    private func advance(_ terminal: GhosttyTerminal, _ bytes: Slice<UnsafeBufferPointer<UInt8>>) -> Int {
        var stop = GhosttyTerminalWriteStop()
        stop.size = MemoryLayout<GhosttyTerminalWriteStop>.size
        let part = UnsafeBufferPointer(rebasing: bytes)
        guard ghostty_terminal_vt_write_until(terminal, part.baseAddress, part.count, GHOSTTY_TERMINAL_BOUNDARY_OSC_START.rawValue,
                                              &stop) == GHOSTTY_SUCCESS else { return part.count }
        (head, headEnded, hasPayload) = ([], false, false)
        return stop.consumed
    }

    /// The index of the byte that ends the sequence. `head` is nil after the first byte of another command.
    private func collect(_ bytes: Slice<UnsafeBufferPointer<UInt8>>) -> Int? {
        for index in bytes.indices {
            let byte = bytes[index], count = head?.count ?? 0
            switch byte {
            case Self.bell, Self.cancel, Self.substitute, Self.escape: return index
            case ..<0x20: break
            case _ where count < Self.command.count && byte != Self.command[count]:
                head = nil
                return nil
            case _ where headEnded: hasPayload = true
            case UInt8(ascii: ";") where count >= Self.command.count: headEnded = true
            case _ where count <= Self.headLimit: head?.append(byte)
            default: break
            }
        }
        return nil
    }

    private func finish(_ end: UInt8) {
        let head = head ?? []
        self.head = nil
        guard end == Self.escape || end == Self.bell else { return }
        let fields = head.count > Self.headLimit ? nil : Self.fields(head.dropFirst(Self.command.count))
        let password = fields.flatMap(Self.password)
        switch fields?["type"] {
        case Array("read".utf8): read = password
        case Array("write".utf8): write = hasPayload ? nil : password
        case Array("wdata".utf8), Array("walias".utf8): break
        default: write = nil
        }
    }

    /// The last value of each field, or nil for a head that the library drops (kitty/clipboard_command.zig).
    private static func fields(_ head: ArraySlice<UInt8>) -> [String: [UInt8]]? {
        var fields: [String: [UInt8]] = [:]
        for field in head.split(separator: UInt8(ascii: ":"), omittingEmptySubsequences: false) {
            guard let equals = field.firstIndex(of: UInt8(ascii: "=")) else { return nil }
            fields[String(decoding: field[..<equals], as: UTF8.self)] = Array(field[(equals + 1)...])
        }
        return fields
    }

    /// Nil also when the library refuses another value, because it then keeps the write that was open before.
    private static func password(_ fields: [String: [UInt8]]) -> [UInt8]? {
        let isAccepted = [("pw", 128), ("name", 256), ("mime", 256)].allSatisfy { name, limit in
            let value = Data(fields[name] ?? [])
            guard let text = Data(base64Encoded: value), text.base64EncodedData() == value else { return false }
            return text.count <= limit && String(validating: text, as: UTF8.self) != nil
        }
        return isAccepted ? fields["pw"] : nil
    }
}
