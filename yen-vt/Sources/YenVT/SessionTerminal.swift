import Darwin

struct SessionInput: Sendable {
    let record: String
    let bytes: [UInt8]
}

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

    var isLive: Bool { current() != nil }

    /// A join can rewrite labels and replay the startup banner. Only the creating client parents the daemon.
    func created(by group: pid_t) -> Bool? {
        guard group > 0, let owner = openTerminal() else { return nil }
        defer { Darwin.close(owner.fd) }
        guard let client = Self.connectedClient(in: group, daemon: owner.daemon) else { return nil }
        var info = proc_bsdshortinfo()
        let length = Int32(MemoryLayout<proc_bsdshortinfo>.stride)
        guard proc_pidinfo(owner.daemon, PROC_PIDT_SHORTBSDINFO, 0, &info, length) == length else { return nil }
        return pid_t(bitPattern: info.pbsi_ppid) == client
    }

    private static func connectedClient(in group: pid_t, daemon: pid_t) -> pid_t? {
        // login can lead the group while its child runs the client.
        let stride = MemoryLayout<pid_t>.stride
        let kind = UInt32(PROC_PGRP_ONLY)
        let bytes = proc_listpids(kind, UInt32(group), nil, 0)
        guard bytes > 0 else { return nil }
        var pids = [pid_t](repeating: 0, count: Int(bytes) / stride + 8)
        let count = proc_listpids(kind, UInt32(group), &pids, Int32(pids.count * stride))
        guard count > 0 else { return nil }
        let peers = connections(daemon)
        return pids.prefix(Int(count) / stride).first { pid in
            pid > 0 && connections(pid).contains { link in
                peers.contains { $0.socket == link.peer && $0.peer == link.socket }
            }
        }
    }

    // A saved helper can switch to raw mode before exec. Match both ends of the live Unix socket.
    private static func connections(_ pid: pid_t) -> [(socket: UInt64, peer: UInt64)] {
        let stride = MemoryLayout<proc_fdinfo>.stride
        let bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
        guard bytes > 0 else { return [] }
        var files = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(bytes) / stride + 8)
        let count = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, &files, Int32(files.count * stride))
        guard count > 0 else { return [] }
        let size = Int32(MemoryLayout<socket_fdinfo>.stride)
        return files.prefix(Int(count) / stride).compactMap { file in
            guard file.proc_fdtype == PROX_FDTYPE_SOCKET else { return nil }
            var socket = socket_fdinfo()
            guard proc_pidfdinfo(pid, file.proc_fd, PROC_PIDFDSOCKETINFO, &socket, size) == size,
                  socket.psi.soi_family == AF_UNIX, socket.psi.soi_proto.pri_un.unsi_conn_so != 0 else { return nil }
            return (socket.psi.soi_so, socket.psi.soi_proto.pri_un.unsi_conn_so)
        }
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
        guard let owner = openTerminal() else { return nil }
        descriptor = (owner.fd, stamp)
        return owner.fd
    }

    private func openTerminal() -> (fd: Int32, daemon: pid_t)? {
        guard let path = path() else { return nil }
        let fd = open(path, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        // An old record can name a reused terminal. Its session leader must belong to the named daemon.
        var info = stat()
        guard fstat(fd, &info) == 0, let session = record.split(separator: "/").last?.dropLast(".tty".count) else {
            Darwin.close(fd)
            return nil
        }
        for process in Self.processes(on: info.st_rdev) where getsid(process.kp_proc.p_pid) == process.kp_proc.p_pid {
            let arguments = Self.arguments(of: process.kp_eproc.e_ppid)
            if arguments.contains(String(session)) { return (fd, process.kp_eproc.e_ppid) }
        }
        Darwin.close(fd)
        return nil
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
        let fd = open(record, O_RDONLY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return nil }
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
