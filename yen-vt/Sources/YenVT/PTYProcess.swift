// The child process on a pseudo-terminal the pane owns. The library has no
// pty (guide-effects), so launch, environment, working folder, window size,
// reading, writing, signals, exit status and teardown are all here.
import Darwin
import Dispatch
import Foundation
import YenVTPTY

/// What to start. The child gets exactly `environment`: nothing is inherited.
public struct LaunchSpec: Sendable, Equatable {
    public var executable: String
    public var arguments: [String]
    public var environment: [String: String]
    public var workingDirectory: String?

    public init(executable: String, arguments: [String], environment: [String: String],
                workingDirectory: String?) {
        self.executable = executable
        self.arguments = arguments
        self.environment = environment
        self.workingDirectory = workingDirectory
    }

    /// The identity variables every pane child gets, on top of `environment`.
    func resolvedEnvironment() -> [String] {
        var env = environment
        env["TERM"] = IdentityEnvironment.term
        env["TERM_PROGRAM"] = IdentityEnvironment.termProgram
        env["COLORTERM"] = IdentityEnvironment.colorTerm
        return env.keys.sorted().map { "\($0)=\(env[$0]!)" }
    }
}

final class PTYProcess: @unchecked Sendable {
    /// The largest chunk the reader hands to the parser before it waits.
    static let chunkSize = 64 * 1024

    let pid: pid_t
    private let master: Int32
    private let readQueue: DispatchQueue
    private let writeQueue: DispatchQueue
    private var readSource: DispatchSourceRead?
    private var exitSource: DispatchSourceProcess?
    // Owned by writeQueue.
    private var pending: [UInt8] = []
    private var writeSource: DispatchSourceWrite?
    private var writeSuspended = true
    private let lock = NSLock()
    private var exitStatus: ProcessExit?
    private var closed = false
    private var bytesRead = 0

    /// Start the child. `onOutput` runs on the read queue and must consume the
    /// bytes before it returns; the reader reads nothing more until it does,
    /// which is the backpressure. `onExit` runs once with the wait status.
    init(spec: LaunchSpec, geometry: Geometry, label: String,
         onOutput: @escaping @Sendable (UnsafeRawBufferPointer) -> Void,
         onEnd: @escaping @Sendable () -> Void,
         onExit: @escaping @Sendable (ProcessExit) -> Void) throws {
        readQueue = DispatchQueue(label: "yen-vt.pty.read.\(label)")
        writeQueue = DispatchQueue(label: "yen-vt.pty.write.\(label)")
        var cArgs = ([spec.executable.split(separator: "/").last.map(String.init) ?? spec.executable]
            + spec.arguments).map { strdup($0) } + [nil]
        var cEnv = spec.resolvedEnvironment().map { strdup($0) } + [nil]
        defer {
            cArgs.forEach { free($0) }
            cEnv.forEach { free($0) }
        }
        var fd: Int32 = -1
        let child = spec.workingDirectory.withOptionalCString { cwd in
            yen_vt_pty_spawn(&fd, geometry.cols, geometry.rows, UInt16(clamping: geometry.widthPixels),
                             UInt16(clamping: geometry.heightPixels), spec.executable, &cArgs, &cEnv, cwd)
        }
        guard child > 0 else { throw VTError.host("forkpty failed: errno \(-child)") }
        guard fd >= 0 else { throw VTError.host("forkpty returned no master descriptor") }
        pid = child
        master = fd
        startExitWatch(onExit)
        startReader(onOutput, onEnd)
    }

    deinit {
        readSource?.cancel()
        exitSource?.cancel()
        writeSource?.cancel()
    }

    var totalBytesRead: Int {
        lock.lock()
        defer { lock.unlock() }
        return bytesRead
    }

    var exit: ProcessExit? {
        lock.lock()
        defer { lock.unlock() }
        return exitStatus
    }

    // MARK: Reading

    private func startReader(_ onOutput: @escaping @Sendable (UnsafeRawBufferPointer) -> Void,
                             _ onEnd: @escaping @Sendable () -> Void) {
        let source = DispatchSource.makeReadSource(fileDescriptor: master, queue: readQueue)
        let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: Self.chunkSize, alignment: 1)
        source.setEventHandler { [weak self, master] in
            let n = read(master, buffer.baseAddress, buffer.count)
            if n > 0 {
                self?.countRead(n)
                onOutput(UnsafeRawBufferPointer(rebasing: buffer[0..<n]))
                return
            }
            if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
            // EOF, or EIO once the child side is gone.
            source.cancel()
        }
        source.setCancelHandler {
            buffer.deallocate()
            onEnd()
        }
        readSource = source
        source.resume()
    }

    private func countRead(_ n: Int) {
        lock.lock()
        bytesRead += n
        lock.unlock()
    }

    // MARK: Writing

    /// Queue bytes for the child, in order. Never blocks the caller, so an
    /// effect callback may call it.
    func write(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        writeQueue.async { [self] in
            pending.append(contentsOf: bytes)
            flush()
        }
    }

    /// Wait until everything queued so far has been written or dropped.
    func drainWrites() {
        writeQueue.sync {}
        while true {
            let empty = writeQueue.sync { pending.isEmpty || isClosed }
            if empty { return }
            usleep(1000)
        }
    }

    private var isClosed: Bool {
        lock.lock()
        defer { lock.unlock() }
        return closed
    }

    private func flush() {
        while !pending.isEmpty {
            if isClosed {
                pending.removeAll()
                return
            }
            let n = pending.withUnsafeBytes { Darwin.write(master, $0.baseAddress, $0.count) }
            if n > 0 {
                pending.removeFirst(n)
                continue
            }
            if n < 0 && errno == EINTR { continue }
            if n < 0 && errno == EAGAIN {
                waitWritable()
                return
            }
            pending.removeAll()
            return
        }
    }

    private func waitWritable() {
        if writeSource == nil {
            let source = DispatchSource.makeWriteSource(fileDescriptor: master, queue: writeQueue)
            source.setEventHandler { [weak self] in
                guard let self else { return }
                if !writeSuspended {
                    writeSource?.suspend()
                    writeSuspended = true
                }
                flush()
            }
            writeSource = source
        }
        if writeSuspended {
            writeSuspended = false
            writeSource?.resume()
        }
    }

    // MARK: Size, signals, exit

    func resize(_ g: Geometry) throws {
        guard !isClosed else { return }
        if yen_vt_pty_resize(master, g.cols, g.rows, UInt16(clamping: g.widthPixels),
                             UInt16(clamping: g.heightPixels)) != 0 {
            throw VTError.host("TIOCSWINSZ failed: errno \(errno)")
        }
    }

    /// Signal the child this pane started, and nothing else.
    func signal(_ sig: Int32) throws {
        guard exit == nil else { return }
        if Darwin.kill(pid, sig) != 0 { throw VTError.host("kill(\(sig)) failed: errno \(errno)") }
    }

    /// The pty's foreground process group, which the reference reads for
    /// process queries.
    var foregroundProcessGroup: pid_t {
        isClosed ? -1 : yen_vt_pty_foreground(master)
    }

    private func startExitWatch(_ onExit: @escaping @Sendable (ProcessExit) -> Void) {
        let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: readQueue)
        source.setEventHandler { [weak self] in
            guard let self, let status = reap(blocking: false) else { return }
            source.cancel()
            onExit(status)
        }
        exitSource = source
        source.resume()
        // A child that exits before the source exists still gets reaped.
        readQueue.async { [weak self] in
            guard let self, let status = reap(blocking: false) else { return }
            exitSource?.cancel()
            onExit(status)
        }
    }

    /// waitpid on our own pid only. Returns the status once.
    private func reap(blocking: Bool) -> ProcessExit? {
        lock.lock()
        defer { lock.unlock() }
        if exitStatus != nil { return nil }
        var status: Int32 = 0
        let r = waitpid(pid, &status, blocking ? 0 : WNOHANG)
        guard r == pid else { return nil }
        exitStatus = ProcessExit(waitStatus: status)
        return exitStatus
    }

    /// Hang up the pty, which sends SIGHUP to the child's session, wait up to
    /// `grace`, then SIGKILL the recorded pid and reap it.
    @discardableResult
    func terminate(grace: TimeInterval = 2) -> ProcessExit? {
        lock.lock()
        let wasClosed = closed
        closed = true
        lock.unlock()
        if !wasClosed {
            readSource?.cancel()
            writeQueue.sync {
                writeSource?.cancel()
                if writeSuspended { writeSource?.resume() }
                writeSource = nil
                pending.removeAll()
            }
            Darwin.close(master)
        }
        let deadline = Date().addingTimeInterval(grace)
        while Date() < deadline {
            if let done = exit { return done }
            if let status = reap(blocking: false) { return status }
            usleep(10_000)
        }
        Darwin.kill(pid, SIGKILL)
        return reap(blocking: true) ?? exit
    }
}

private extension Optional where Wrapped == String {
    func withOptionalCString<R>(_ body: (UnsafePointer<CChar>?) -> R) -> R {
        switch self {
        case let .some(s): return s.withCString { body($0) }
        case .none: return body(nil)
        }
    }
}
