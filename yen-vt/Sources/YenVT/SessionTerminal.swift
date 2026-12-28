import Darwin

/// The session's own terminal. The pane's terminal belongs to the helper, which keeps it raw,
/// so only this one tells that a program reads a password.
final class SessionTerminal {
    private struct Stamp: Equatable {
        let device: dev_t, file: ino_t, size: off_t, seconds, nanoseconds: Int
    }

    /// `<ZMX_DIR>/<session>.tty`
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

    /// zmx starts a new session when the socket beside the record is absent or refuses a connection, and else joins the
    /// one that runs (src/loop.zig ensureSession).
    static func sessionRuns(record: String) -> Bool {
        var address = sockaddr_un()
        let path = Array(record.utf8.dropLast(".tty".utf8.count))
        guard path.count < MemoryLayout.size(ofValue: address.sun_path) else { return false }
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return true }
        defer { Darwin.close(fd) }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        _ = fcntl(fd, F_SETFL, O_NONBLOCK)
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        return result == 0 || (errno != ENOENT && errno != ECONNREFUSED)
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
        guard isCurrent(fd) else {
            Darwin.close(fd)
            return nil
        }
        descriptor = (fd, stamp)
        return fd
    }

    /// A record can outlive its session, and the system then gives the terminal to another program. zmx starts the
    /// session's first program from a process that has the session's name as an argument. An open terminal keeps its
    /// number, so one check is enough.
    private func isCurrent(_ fd: Int32) -> Bool {
        var info = stat()
        guard fstat(fd, &info) == 0, let session = record.split(separator: "/").last?.dropLast(".tty".count) else { return false }
        return Self.processes(on: info.st_rdev).contains {
            getsid($0.kp_proc.p_pid) == $0.kp_proc.p_pid && Self.arguments(of: $0.kp_eproc.e_ppid).contains(String(session))
        }
    }

    private static func processes(on terminal: dev_t) -> [kinfo_proc] {
        var query = [CTL_KERN, KERN_PROC, KERN_PROC_TTY, terminal]
        var size = 0
        guard sysctl(&query, 4, nil, &size, nil, 0) == 0 else { return [] }
        let stride = MemoryLayout<kinfo_proc>.stride
        var found = [kinfo_proc](repeating: kinfo_proc(), count: size / stride + 16)
        size = found.count * stride
        guard sysctl(&query, 4, &found, &size, nil, 0) == 0 else { return [] }
        return Array(found.prefix(size / stride))
    }

    /// The kernel gives the count, the program's path, zero bytes, then the arguments (xnu bsd/kern/kern_sysctl.c, sysctl_procargsx).
    private static func arguments(of process: pid_t) -> [String] {
        var query = [CTL_KERN, KERN_PROCARGS2, process]
        var size = 0
        guard sysctl(&query, 3, nil, &size, nil, 0) == 0 else { return [] }
        var bytes = [UInt8](repeating: 0, count: size)
        guard sysctl(&query, 3, &bytes, &size, nil, 0) == 0, size > 4 else { return [] }
        let count = bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        let words = bytes[4..<size].drop { $0 != 0 }.drop { $0 == 0 }
        return words.split(separator: 0, omittingEmptySubsequences: false).prefix(Int(count)).map { String(decoding: $0, as: UTF8.self) }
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
