import Darwin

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
        let name = path.dropFirst("/dev/".count)
        guard path.hasPrefix("/dev/tty"), name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        return path
    }
}
