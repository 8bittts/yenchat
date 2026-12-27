import Darwin
import Foundation

/// A pane that runs in the bundled `zmx`, so its shell outlives the app. The engine's half of this is
/// yen-terminal/overlays/src/termio/yen_session.zig; both kinds of pane must attach the same session.
struct PaneSession {
    static let nameKey = "YEN_PERSISTENT_SESSION"
    static let helperKey = "YEN_PERSISTENT_SESSION_ZMX"
    /// `zmx` sets this inside a session and refuses to attach while it is set.
    static let insideKey = "ZMX_SESSION"

    let name: String
    let helper: String
    /// The file in which the helper names the session's own terminal.
    let record: String?

    /// Take the session the app asks for out of the child's environment, which never keeps the request.
    init?(takenFrom environment: inout [String: String], bundle: String?) {
        environment.removeValue(forKey: Self.insideKey)
        let saved = environment.removeValue(forKey: Self.helperKey)
        guard let name = environment.removeValue(forKey: Self.nameKey), Self.valid(name) else { return nil }
        let candidates = [saved.flatMap { $0.hasPrefix("/") ? $0 : nil }, bundle.map { $0 + "/bin/zmx" }]
        guard let helper = candidates.compactMap({ $0 }).first(where: { access($0, F_OK) == 0 }) else { return nil }
        self.name = name
        self.helper = helper
        record = environment["ZMX_DIR"].map { "\($0)/\(name).tty" }
    }

    /// The name enters a shell line without quotes.
    static func valid(_ name: String) -> Bool {
        (1...64).contains(name.utf8.count) && name.utf8.allSatisfy {
            switch $0 {
            case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"),
                 UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "-"): true
            default: false
            }
        }
    }

    /// The shell in the session starts as `login` starts one without a session.
    func wrapping(_ line: String) -> String {
        "\(ShellWord.quoted(helper)) attach \(name) /bin/bash --noprofile --norc -c \(ShellWord.quoted("exec -l " + line))"
    }
}

/// The session's own terminal. The pane's terminal belongs to the helper, which keeps it raw,
/// so only this one tells that a program reads a password.
final class SessionTerminal {
    private struct Stamp: Equatable {
        let device: dev_t, file: ino_t, size: off_t, seconds, nanoseconds: Int
    }

    private let record: String
    private var descriptor: (number: Int32, stamp: Stamp)?

    init(record: String) { self.record = record }

    deinit { close() }

    /// Nil when the record or the terminal cannot be read.
    func readsPassword() -> Bool? {
        guard let fd = current() else { return nil }
        guard let reads = Self.readsPassword(fd) else {
            close()
            return nil
        }
        return reads
    }

    static func readsPassword(_ fd: Int32) -> Bool? {
        var mode = termios()
        guard tcgetattr(fd, &mode) == 0 else { return nil }
        return mode.c_lflag & tcflag_t(ICANON | ECHO) == tcflag_t(ICANON)
    }

    func close() {
        if let descriptor { Darwin.close(descriptor.number) }
        descriptor = nil
    }

    /// The helper writes the record again for each new session, and then the open terminal is an old one.
    private func current() -> Int32? {
        var info = stat()
        guard stat(record, &info) == 0 else {
            close()
            return nil
        }
        let stamp = Stamp(device: info.st_dev, file: info.st_ino, size: info.st_size,
                          seconds: info.st_mtimespec.tv_sec, nanoseconds: info.st_mtimespec.tv_nsec)
        if let descriptor, descriptor.stamp == stamp { return descriptor.number }
        close()
        guard let path = path() else { return nil }
        let fd = open(path, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        descriptor = (fd, stamp)
        return fd
    }

    private func path() -> String? {
        let fd = open(record, O_RDONLY | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        var bytes = [UInt8](repeating: 0, count: 255)
        let count = read(fd, &bytes, bytes.count)
        guard count > 0 else { return nil }
        var text = bytes.prefix(count)
        while text.last == UInt8(ascii: "\n") { text.removeLast() }
        let path = String(decoding: text, as: UTF8.self)
        guard path.hasPrefix("/dev/tty"), path.utf8.dropFirst("/dev/".utf8.count).allSatisfy({
            $0 != UInt8(ascii: "-") && PaneSession.valid(String(UnicodeScalar($0)))
        }) else { return nil }
        return path
    }
}
