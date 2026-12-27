// The child process on a pseudo-terminal the pane owns. The library has no
// pty (guide-effects), so launch, environment, working folder, window size,
// reading, writing, signals, exit status and teardown are all here.
import Darwin
import Dispatch
import Foundation
import Synchronization
import YenVTPTY

/// What to start. The child gets exactly `environment`: nothing is inherited.
public struct LaunchSpec: Sendable, Equatable {
    public var executable: String
    public var arguments: [String]
    public var environment: [String: String]
    public var workingDirectory: String?
    /// Nil before preparation. Even a shell without overrides must be prepared only once.
    var shellIdentityOverrides: Set<String>?
    var commandForm: CommandForm = .direct

    public init(executable: String, arguments: [String], environment: [String: String],
                workingDirectory: String?) {
        self.executable = executable
        self.arguments = arguments
        self.environment = environment
        self.workingDirectory = workingDirectory
    }

    /// Check the caller's strings before identity overrides and C string conversion.
    public func validate(term: String = IdentityEnvironment.term) throws {
        guard !executable.isEmpty else { throw VTError.host("Missing launch executable") }
        guard !executable.utf8.contains(0), workingDirectory?.utf8.contains(0) != true else {
            throw VTError.host("A launch path cannot contain a null byte")
        }
        guard !arguments.contains(where: { $0.utf8.contains(0) }) else {
            throw VTError.host("A launch argument cannot contain a null byte")
        }
        guard !term.isEmpty, !term.utf8.contains(0) else {
            throw VTError.host("The terminal name cannot be empty or contain a null byte")
        }
        for (key, value) in environment {
            guard !key.isEmpty, !key.utf8.contains(0), !key.utf8.contains(UInt8(ascii: "=")) else {
                throw VTError.host("An environment name cannot be empty or contain = or a null byte")
            }
            guard !value.utf8.contains(0) else {
                throw VTError.host("An environment value cannot contain a null byte")
            }
        }
    }

    /// Apply identity defaults to inherited values at the final child boundary.
    func resolvedEnvironment(term: String) -> [String] {
        var env = environment
        env["TERM"] = term
        env["TERM_PROGRAM"] = IdentityEnvironment.termProgram
        env["COLORTERM"] = IdentityEnvironment.colorTerm
        for key in shellIdentityOverrides ?? [] {
            if let configured = environment[key] { env[key] = configured }
        }
        return env.keys.sorted().map { "\($0)=\(env[$0]!)" }
    }
}

/// The pty master descriptor. Every use goes through `use`, and `close` runs
/// once, so nothing touches the number after it is closed, when the kernel
/// may already have given it to another pane.
private final class Descriptor: @unchecked Sendable {
    let number: Int32
    private let lock = NSLock()
    private var open = true

    init(_ number: Int32) {
        self.number = number
    }

    /// Run `body` on the descriptor while it is open; nil once it is closed.
    func use<R>(_ body: (Int32) -> R) -> R? {
        lock.lock()
        defer { lock.unlock() }
        return open ? body(number) : nil
    }

    func close() {
        lock.lock()
        let wasOpen = open
        open = false
        lock.unlock()
        if wasOpen { Darwin.close(number) }
    }
}

// Only the reader queue changes the window. A full window suspends
// the source until the parser has returned space for the next read.
private final class OutputWindow: @unchecked Sendable {
    private let parser: DispatchQueue
    private let source: DispatchSourceRead
    private let reader: DispatchQueue
    private let descriptor: Descriptor
    private weak var process: PTYProcess?
    private let consume: @Sendable (UnsafeRawBufferPointer) -> Void
    private let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: PTYProcess.chunkSize, alignment: 1)
    private var available = PTYProcess.chunkSize
    private var exitTail = 0..<0
    private enum ExitCheck { case idle, pending, done }
    private var exitCheck = ExitCheck.idle

    init(source: DispatchSourceRead, reader: DispatchQueue, parser: DispatchQueue,
         descriptor: Descriptor, process: PTYProcess,
         consume: @escaping @Sendable (UnsafeRawBufferPointer) -> Void) {
        self.parser = parser
        self.source = source
        self.reader = reader
        self.descriptor = descriptor
        self.process = process
        self.consume = consume
    }

    deinit { buffer.deallocate() }

    func readAvailable() {
        let count = read(upTo: available)
        if count == 0 {
            source.cancel()
        } else if count > 0 {
            deliver(0..<count)
            if available == 0 {
                source.suspend()
                checkExitLater()
            }
        }
    }

    private func read(upTo limit: Int) -> Int {
        let count = descriptor.use { fd in
            let n = Darwin.read(fd, buffer.baseAddress, limit)
            if n < 0 && errno != EAGAIN && errno != EINTR { return 0 }
            return n
        } ?? 0
        if count > 0 { process?.countRead(count) }
        return count
    }

    // Darwin can discard the tty's final bytes before waitpid returns.
    // While suspended the existing read buffer is free for one last chunk.
    private func checkExitLater() {
        guard exitCheck == .idle, !source.isCancelled else { return }
        exitCheck = .pending
        reader.asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
            guard let self else { return }
            exitCheck = .idle
            guard available == 0, !source.isCancelled, let process, process.exit == nil else { return }
            guard process.isExiting else { return checkExitLater() }
            let count = read(upTo: buffer.count)
            if count < 0 { return checkExitLater() }
            exitCheck = .done
            exitTail = 0..<count
        }
    }

    private func deliver(_ range: Range<Int>) {
        let count = range.count
        assert(count > 0 && count <= available)
        let bytes = Array(buffer[range])
        available -= count
        parser.async { [self] in
            bytes.withUnsafeBytes(consume)
            reader.async { [self] in returnCredit(count) }
        }
    }

    private func returnCredit(_ count: Int) {
        let paused = available == 0
        available += count
        guard paused else { return }
        if !exitTail.isEmpty {
            let part = exitTail.prefix(available)
            exitTail = exitTail.dropFirst(part.count)
            deliver(part)
        }
        if available > 0 { source.resume() }
    }

    func finish(_ end: @escaping @Sendable () -> Void) {
        parser.async(execute: end)
    }
}

// Registration may overlap another forkpty. Objective-C method lookup on a
// FileHandle can stall against the runtime's fork preparation under TSan.
private final class LaunchWriter: Sendable {
    private let descriptor: Atomic<Int32>

    init(_ fd: Int32) { descriptor = Atomic(fd) }

    deinit {
        let fd = descriptor.load(ordering: .relaxed)
        if fd >= 0 { Darwin.close(fd) }
    }

    func signal(start: Bool) {
        let fd = descriptor.exchange(-1, ordering: .relaxed)
        guard fd >= 0 else { return }
        var byte: UInt8 = start ? 1 : 0
        while Darwin.write(fd, &byte, 1) == -1 && errno == EINTR {}
        Darwin.close(fd)
    }
}

final class PTYProcess: @unchecked Sendable {
    /// The parser queue limit, including its active chunk. The read buffer is separate.
    static let chunkSize = 64 * 1024

    let pid: pid_t
    private let descriptor: Descriptor
    private let readQueue: DispatchQueue
    private let writeQueue: DispatchQueue
    /// Entered for each dispatch source on the descriptor and left in that
    /// source's cancel handler. The descriptor closes only when the group is
    /// empty: closed earlier, a handler that is still running could use a
    /// number the kernel has given to another pane (dispatch_source_create(3)).
    private let sources = DispatchGroup()
    private let onOutput: @Sendable (UnsafeRawBufferPointer) -> Void
    private let onEnd: @Sendable () -> Void
    private let delivery = DispatchQueue(label: "yen-vt.pty.output")
    private var started = false
    private let onExit: @Sendable (ProcessExit) -> Void
    private let reapLock = NSLock()
    private var readSource: DispatchSourceRead?
    private let exitSource: DispatchSourceProcess
    // Owned by writeQueue.
    private var pending: [UInt8] = []
    private var writeSource: DispatchSourceWrite?
    private var writeSuspended = true
    private let lock = NSLock()
    private var exitStatus: ProcessExit?
    private var closed = false
    private var bytesRead = 0

    /// Start the child. Nothing reaches the parser until `startReading()`. `onOutput`
    /// consumes the bytes in order before the end notification. `onExit` runs once with the wait status.
    init(spec: LaunchSpec, geometry: Geometry, label: String, term: String = IdentityEnvironment.term,
         duplicate: (String) -> UnsafeMutablePointer<CChar>? = { strdup($0) },
         onOutput: @escaping @Sendable (UnsafeRawBufferPointer) -> Void,
         onEnd: @escaping @Sendable () -> Void,
         onExit: @escaping @Sendable (ProcessExit) -> Void) throws {
        try spec.validate(term: term)
        readQueue = DispatchQueue(label: "yen-vt.pty.read.\(label)")
        writeQueue = DispatchQueue(label: "yen-vt.pty.write.\(label)")
        // An initial combining mark in the filename can join the preceding slash.
        let name = spec.executable.utf8.split(separator: UInt8(ascii: "/")).last
        let argv0 = name.map { String(decoding: $0, as: UTF8.self) } ?? spec.executable
        var cArgs = ([argv0] + spec.arguments).map(duplicate)
        var cEnv = spec.resolvedEnvironment(term: term).map(duplicate)
        defer {
            cArgs.forEach { free($0) }
            cEnv.forEach { free($0) }
        }
        guard !cArgs.contains(nil), !cEnv.contains(nil) else {
            throw VTError.host("Cannot allocate the PTY arguments or environment")
        }
        cArgs.append(nil)
        cEnv.append(nil)
        // A fast child can exit and lose its buffered output before the
        // master has a reader. Start it only after dispatch registers the fd.
        var ready: [Int32] = [-1, -1]
        guard Darwin.pipe(&ready) == 0 else { throw VTError.host("PTY pipe failed: errno \(errno)") }
        defer { Darwin.close(ready[0]) }
        let launchWriter = LaunchWriter(ready[1])
        guard ready.allSatisfy({ $0 > STDERR_FILENO && fcntl($0, F_SETFD, FD_CLOEXEC) == 0 }),
              fcntl(ready[1], F_SETNOSIGPIPE, 1) == 0 else {
            throw VTError.host("Cannot configure the PTY launch pipe")
        }
        var fd: Int32 = -1
        var stage = YEN_VT_PTY_STAGE_NONE
        let child = spec.workingDirectory.withOptionalCString { cwd in
            yen_vt_pty_spawn_with_stage(&fd, geometry.cols, geometry.rows,
                                        UInt16(clamping: geometry.widthPixels), UInt16(clamping: geometry.heightPixels),
                                        spec.executable, &cArgs, &cEnv, cwd, ready, &stage)
        }
        try Self.checkSpawn(child, stage: stage)
        guard fd >= 0 else { throw VTError.host("forkpty returned no master descriptor") }
        pid = child
        descriptor = Descriptor(fd)
        self.onOutput = onOutput
        self.onEnd = onEnd
        self.onExit = onExit
        let exitQueue = DispatchQueue(label: "yen-vt.pty.exit")
        exitSource = DispatchSource.makeProcessSource(identifier: child, eventMask: .exit, queue: exitQueue)
        // The reader must be registered independently of the host wiring the reply path.
        delivery.suspend()
        installReader(launchWriter)
        startExitWatch(on: exitQueue)
    }

    static func checkSpawn(_ child: pid_t, stage: yen_vt_pty_stage) throws {
        guard child <= 0 else { return }
        let operation = switch stage {
        case YEN_VT_PTY_STAGE_PREPARE: "PTY spawn preparation"
        case YEN_VT_PTY_STAGE_FORKPTY: "forkpty"
        case YEN_VT_PTY_STAGE_MASTER: "PTY master setup"
        default: "PTY spawn"
        }
        throw VTError.host("\(operation) failed: errno \(-Int64(child))")
    }

    deinit {
        exitSource.cancel()
        if !started { delivery.resume() }
        // A pane always terminates first; this covers a process dropped
        // without it. Nothing else can reach the sources by now.
        guard !closed else { return }
        readSource?.cancel()
        if let source = writeSource {
            source.cancel()
            if writeSuspended { source.resume() }
        }
        closeWhenSourcesFinish()
    }

    /// Whether the pty descriptor is still open.
    var descriptorIsOpen: Bool { descriptor.use { _ in true } ?? false }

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

    /// Begin handing output to `onOutput`. The owner calls this once, after
    /// it has wired everything a reply needs: a child can ask a question in
    /// its first bytes.
    func startReading() {
        lock.lock()
        defer { lock.unlock() }
        guard !started else { return }
        started = true
        delivery.resume()
    }

    private func installReader(_ writer: LaunchWriter) {
        let source = DispatchSource.makeReadSource(fileDescriptor: descriptor.number, queue: readQueue)
        source.setRegistrationHandler { [weak self] in
            writer.signal(start: self?.isClosed == false)
        }
        let window = OutputWindow(source: source, reader: readQueue, parser: delivery,
                                  descriptor: descriptor, process: self, consume: onOutput)
        source.setEventHandler { window.readAvailable() }
        sources.enter()
        source.setCancelHandler { [sources, onEnd] in
            writer.signal(start: false)
            window.finish {
                onEnd()
                sources.leave()
            }
        }
        readSource = source
        source.resume()
    }

    // Once exit starts Darwin can no longer find the child's group, even
    // while the tty is draining. Never query a pid after it has been reaped.
    fileprivate var isExiting: Bool {
        guard reapLock.try() else { return false }
        defer { reapLock.unlock() }
        return exit == nil && getpgid(pid) == -1 && errno == ESRCH
    }

    fileprivate func countRead(_ n: Int) {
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
            let (n, code) = descriptor.use { fd -> (Int, Int32) in
                let n = pending.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
                return (n, errno)
            } ?? (0, 0)
            if n > 0 {
                pending.removeFirst(n)
                continue
            }
            if n < 0 && code == EINTR { continue }
            if n < 0 && code == EAGAIN {
                waitWritable()
                return
            }
            pending.removeAll()
            return
        }
    }

    private func waitWritable() {
        if writeSource == nil {
            let source = DispatchSource.makeWriteSource(fileDescriptor: descriptor.number, queue: writeQueue)
            source.setEventHandler { [weak self] in
                guard let self else { return }
                if !writeSuspended {
                    writeSource?.suspend()
                    writeSuspended = true
                }
                flush()
            }
            sources.enter()
            source.setCancelHandler { [sources] in sources.leave() }
            writeSource = source
        }
        if writeSuspended {
            writeSuspended = false
            writeSource?.resume()
        }
    }

    // MARK: Size, signals, exit

    func resize(_ g: Geometry, injectedError: Int32? = nil) throws {
        guard !isClosed else { throw VTError.host("Cannot resize a closed PTY") }
        let code = injectedError ?? descriptor.use { fd -> Int32 in
            yen_vt_pty_resize(fd, g.cols, g.rows, UInt16(clamping: g.widthPixels),
                              UInt16(clamping: g.heightPixels)) == 0 ? 0 : errno
        }
        guard let code else { throw VTError.host("Cannot resize a closed PTY") }
        if code != 0 { throw VTError.host("TIOCSWINSZ failed: errno \(code)") }
    }

    /// Signal the child this pane started, and nothing else.
    func signal(_ sig: Int32) throws {
        reapLock.lock()
        defer { reapLock.unlock() }
        guard exit == nil else { return }
        if Darwin.kill(pid, sig) != 0 { throw VTError.host("kill(\(sig)) failed: errno \(errno)") }
    }

    /// The pty's foreground process group, which the reference reads for
    /// process queries.
    var foregroundProcessGroup: pid_t {
        isClosed ? -1 : descriptor.use { yen_vt_pty_foreground($0) } ?? -1
    }

    /// The child reads a line without echo.
    var readsPassword: Bool {
        !isClosed && descriptor.use(Self.readsPassword) == true
    }

    private static func readsPassword(_ fd: Int32) -> Bool {
        var mode = termios()
        return tcgetattr(fd, &mode) == 0 && mode.c_lflag & tcflag_t(ICANON | ECHO) == tcflag_t(ICANON)
    }

    /// The same for the terminal that a session's daemon wrote to `file`; nil when it names none. An open
    /// descriptor would keep that terminal alive after its shell (src/termio/yen_session.zig openInnerTty).
    static func sessionReadsPassword(_ file: String) -> Bool? {
        let source = open(file, O_RDONLY | O_CLOEXEC | O_NONBLOCK)
        guard source >= 0 else { return nil }
        defer { Darwin.close(source) }
        var bytes = [UInt8](repeating: 0, count: 255)
        let count = read(source, &bytes, bytes.count)
        guard count > 0 else { return nil }
        let name = String(decoding: bytes[..<count], as: UTF8.self).trimmingCharacters(in: .newlines)
        guard name.hasPrefix("/dev/tty"),
              name.dropFirst(5).allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return nil }
        let terminal = open(name, O_RDONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)
        guard terminal >= 0 else { return nil }
        defer { Darwin.close(terminal) }
        return readsPassword(terminal)
    }

    private func startExitWatch(on exitQueue: DispatchQueue) {
        exitSource.setEventHandler { [weak self] in
            // Darwin can deliver the only exit event before the status is waitable.
            _ = self?.reap(blocking: true)
        }
        exitSource.resume()
        // A child that exits before the source exists still gets reaped.
        exitQueue.async { [weak self] in
            _ = self?.reap(blocking: false)
        }
    }

    /// waitpid on our own pid only. Returns the status once.
    private func reap(blocking: Bool, force: Bool = false) -> ProcessExit? {
        reapLock.lock()
        guard exit == nil else {
            reapLock.unlock()
            return nil
        }
        if force { Darwin.kill(pid, SIGKILL) }
        var status: Int32 = 0
        var r: pid_t
        repeat { r = waitpid(pid, &status, blocking ? 0 : WNOHANG) } while r == -1 && errno == EINTR
        guard r == pid else {
            reapLock.unlock()
            return nil
        }
        let result = ProcessExit(waitStatus: status)
        lock.lock()
        exitStatus = result
        lock.unlock()
        reapLock.unlock()
        exitSource.cancel()
        onExit(result)
        return result
    }

    /// Close the descriptor once every dispatch source on it has finished
    /// cancelling. Call it after the sources are cancelled.
    private func closeWhenSourcesFinish() {
        let descriptor = descriptor
        sources.notify(queue: readQueue) { descriptor.close() }
    }

    /// Hang up the pty, which sends SIGHUP to the child's session, wait up to
    /// `grace`, then SIGKILL the recorded pid and reap it. The hangup happens
    /// when the reader has left its handler, so a reader that is held back
    /// delays it and the child is killed at the end of the grace period.
    @discardableResult
    func terminate(grace: TimeInterval = 2) -> ProcessExit? {
        lock.lock()
        let wasClosed = closed
        closed = true
        let reader = readSource
        lock.unlock()
        if !wasClosed {
            startReading()
            reader?.cancel()
            writeQueue.sync {
                // A cancelled source runs its cancel handler only when it is
                // not suspended.
                writeSource?.cancel()
                if writeSuspended { writeSource?.resume() }
                writeSuspended = false
                writeSource = nil
                pending.removeAll()
            }
            closeWhenSourcesFinish()
        }
        let deadline = Date().addingTimeInterval(grace)
        while Date() < deadline {
            if let done = exit { return done }
            if let status = reap(blocking: false) { return status }
            usleep(10_000)
        }
        return reap(blocking: true, force: true) ?? exit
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
