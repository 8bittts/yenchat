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

// Only the reader queue changes the window. A full window suspends the source
// until the parser returns space. Output that arrives while the parser works
// waits here and goes over as one batch.
private final class OutputWindow: @unchecked Sendable {
    private let parser: DispatchQueue
    private let source: DispatchSourceRead
    private let reader: DispatchQueue
    private let descriptor: Descriptor
    /// The descriptor stays open until everything in it has left.
    private let users: DispatchGroup
    private let childIsGone: DispatchGroup
    private weak var process: PTYProcess?
    private let consume: @Sendable (UnsafeRawBufferPointer) -> Void
    private let openChildSide: @Sendable (Int32) -> Int32
    private let onFailure: @Sendable (String) -> Void
    private let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: PTYProcess.chunkSize, alignment: 1)
    private var waiting: [UInt8] = []
    private var parsing = 0
    private var childSide: Descriptor?
    private var opening = false
    private var closing = false
    private var keepsMaster = false
    private var failed = false
    private var checksExit = false

    init(source: DispatchSourceRead, reader: DispatchQueue, parser: DispatchQueue,
         descriptor: Descriptor, users: DispatchGroup, childIsGone: DispatchGroup, process: PTYProcess,
         openChildSide: @escaping @Sendable (Int32) -> Int32, onFailure: @escaping @Sendable (String) -> Void,
         consume: @escaping @Sendable (UnsafeRawBufferPointer) -> Void) {
        self.parser = parser
        self.source = source
        self.reader = reader
        self.descriptor = descriptor
        self.users = users
        self.childIsGone = childIsGone
        self.process = process
        self.openChildSide = openChildSide
        self.onFailure = onFailure
        self.consume = consume
    }

    deinit { buffer.deallocate() }

    private var isFull: Bool { parsing + waiting.count >= PTYProcess.chunkSize }

    func readAvailable() {
        let count = read(limit: PTYProcess.chunkSize)
        if count == 0 { return source.cancel() }
        guard count > 0 else { return releaseChildSide() }
        if parsing + waiting.count >= PTYProcess.chunkSize / 2 { holdChildSide() }
        if parsing == 0 { handOver() }
        if isFull {
            source.suspend()
            checkExitLater()
        }
    }

    /// Fill the window up to `limit`. Zero is the end of the output, less means nothing to read.
    private func read(limit: Int) -> Int {
        let room = min(limit - parsing - waiting.count, buffer.count)
        guard room > 0 else { return -1 }
        let count = descriptor.use { fd in
            let n = Darwin.read(fd, buffer.baseAddress, room)
            return n < 0 && errno != EAGAIN && errno != EINTR ? 0 : n
        } ?? 0
        guard count > 0 else { return count }
        process?.countRead(count)
        waiting.append(contentsOf: buffer[..<count])
        return count
    }

    // Darwin discards unread output 0.6 s after the last child-side descriptor
    // closes. While the window backs up, one of our own keeps that output.
    // If that close already waits for its output, the open waits for the close,
    // so the reader must go on reading and no lock may be held.
    private func holdChildSide() {
        guard childSide == nil, !opening, closing || !source.isCancelled else { return }
        opening = true
        users.enter()
        DispatchQueue.global().async { [self] in
            let fd = openChildSide(descriptor.number), code = errno
            reader.async { [self] in
                opened(fd, code)
                users.leave()
            }
        }
    }

    private func opened(_ fd: Int32, _ code: Int32) {
        opening = false
        guard fd >= 0 else {
            if closing { return keepMaster() }
            // The next read tries again, and one report is enough.
            if !failed { onFailure("Cannot hold the terminal of a busy program: errno \(code)") }
            failed = true
            return
        }
        childSide = Descriptor(fd)
        if source.isCancelled {
            releaseChildSide()
        } else if parsing == 0 {
            readAvailable()
        }
    }

    /// The pane closes. An ending session leader waits for unread output and then takes away every terminal with the
    /// number of its own (xnu bsd/kern/kern_exit.c, vfs_subr.c vn_revoke), so the next pane must not get that number
    /// until the child is gone. The master must close at once to hang up the terminal, so a child side keeps the number.
    func keepNumber() {
        closing = true
        holdChildSide()
    }

    /// Without a child side only the master keeps the number.
    private func keepMaster() {
        keepsMaster = true
        users.enter()
        childIsGone.notify(queue: reader) { [self] in letGoOfMaster() }
    }

    func letGoOfMaster() {
        guard keepsMaster else { return }
        keepsMaster = false
        users.leave()
    }

    /// Without ours the output can end. Closing the last one waits for unread
    /// output, so it must not hold up the reader. After a close it keeps the number.
    func releaseChildSide() {
        guard let held = childSide else { return }
        childSide = nil
        if closing || source.isCancelled {
            childIsGone.notify(queue: .global()) { held.close() }
        } else {
            DispatchQueue.global().async { held.close() }
        }
    }

    // An exiting child waits for its terminal to drain, so its status would wait
    // for the parser. A full window takes the tail, at most one more chunk.
    private func checkExitLater() {
        guard !checksExit, !source.isCancelled else { return }
        checksExit = true
        reader.asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
            guard let self else { return }
            checksExit = false
            guard isFull, let process, process.exit == nil else { return }
            if process.isExiting { _ = read(limit: 2 * PTYProcess.chunkSize) }
            checkExitLater()
        }
    }

    private func handOver() {
        let batch = waiting
        waiting = []
        parsing += batch.count
        parser.async { [self] in
            batch.withUnsafeBytes(consume)
            reader.async { [self] in parsed(batch.count) }
        }
    }

    private func parsed(_ count: Int) {
        let wasFull = isFull
        parsing -= count
        if parsing == 0, !waiting.isEmpty { handOver() }
        if wasFull, !isFull { source.resume() }
        // Our own descriptor hides the end of the output, so look for it when idle.
        if parsing == 0, childSide != nil, !source.isCancelled { readAvailable() }
    }

    func finish(_ end: @escaping @Sendable () -> Void) {
        releaseChildSide()
        if !waiting.isEmpty { handOver() }
        parser.async(execute: end)
    }
}

// Registration may overlap another fork. Objective-C method lookup on a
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
    /// The most output held for the parser, including the batch it is reading.
    /// An exiting child may add one more chunk.
    static let chunkSize = 64 * 1024

    let pid: pid_t
    let started: ContinuousClock.Instant
    private let descriptor: Descriptor
    private let readQueue: DispatchQueue
    private let writeQueue: DispatchQueue
    /// Entered for each dispatch source on the descriptor and left in that source's
    /// cancel handler, and entered while the child side is being opened. The descriptor closes only when the group is
    /// empty: closed earlier, a handler that is still running could use a
    /// number the kernel has given to another pane (dispatch_source_create(3)).
    private let sources = DispatchGroup()
    private let childIsGone = DispatchGroup()
    private let onOutput: @Sendable (UnsafeRawBufferPointer) -> Void
    private let onEnd: @Sendable () -> Void
    private let openChildSide: @Sendable (Int32) -> Int32
    private let onFailure: @Sendable (String) -> Void
    private let delivery = DispatchQueue(label: "yen-vt.pty.output")
    private var delivering = false
    private let onExit: @Sendable (ProcessExit) -> Void
    private let reapLock = NSLock()
    private var readSource: DispatchSourceRead?
    private var window: OutputWindow?
    private let exitSource: DispatchSourceProcess
    // Owned by writeQueue.
    private var awaitingSession = false
    private var pending: [UInt8] = []
    /// Bytes at the front of `pending` the child already has.
    private var sent = 0
    private var writeSource: DispatchSourceWrite?
    private var writeSuspended = true
    private let lock = NSLock()
    private var exitStatus: ProcessExit?
    private var closed = false
    private var bytesRead = 0

    /// Start the child. It becomes the program only when `mayLaunch` then allows it. Nothing reaches the parser until
    /// `startReading()`. `onOutput` consumes the bytes in order before the end notification. `onExit` runs once with
    /// the wait status. `onFailure` tells about a fault that does not stop the pane.
    init(spec: LaunchSpec, geometry: Geometry, label: String, term: String = IdentityEnvironment.term,
         sessionInput: SessionInput? = nil, mayLaunch: @escaping @Sendable () -> Bool = { true },
         duplicate: (String) -> UnsafeMutablePointer<CChar>? = { strdup($0) },
         openChildSide: @escaping @Sendable (Int32) -> Int32 = { yen_vt_pty_open_child_side($0) },
         onFailure: @escaping @Sendable (String) -> Void = { _ in },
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
        guard fd >= 0 else { throw VTError.host("The PTY start returned no master descriptor") }
        pid = child
        started = .now
        descriptor = Descriptor(fd)
        self.onOutput = onOutput
        self.onEnd = onEnd
        self.onExit = onExit
        self.openChildSide = openChildSide
        self.onFailure = onFailure
        let exitQueue = DispatchQueue(label: "yen-vt.pty.exit")
        childIsGone.enter()
        exitSource = DispatchSource.makeProcessSource(identifier: child, eventMask: .exit, queue: exitQueue)
        // The reader must be registered independently of the host wiring the reply path.
        delivery.suspend()
        awaitingSession = sessionInput != nil
        installReader(launchWriter, mayLaunch: mayLaunch)
        startExitWatch(on: exitQueue)
        if let sessionInput {
            let deadline = DispatchTime.now() + .seconds(20)
            writeQueue.async { [weak self] in self?.deliver(sessionInput, by: deadline) }
        }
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
        releaseChildSide()
        if exit == nil { childIsGone.leave() }
        if !delivering { delivery.resume() }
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
        guard !delivering else { return }
        delivering = true
        delivery.resume()
    }

    private func installReader(_ writer: LaunchWriter, mayLaunch: @escaping @Sendable () -> Bool) {
        let source = DispatchSource.makeReadSource(fileDescriptor: descriptor.number, queue: readQueue)
        source.setRegistrationHandler { [weak self] in
            writer.signal(start: self?.isClosed == false && mayLaunch())
        }
        let window = OutputWindow(source: source, reader: readQueue, parser: delivery,
                                  descriptor: descriptor, users: sources, childIsGone: childIsGone, process: self,
                                  openChildSide: openChildSide, onFailure: onFailure, consume: onOutput)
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
        self.window = window
        source.resume()
    }

    private func releaseChildSide() {
        readQueue.async { [window] in window?.releaseChildSide() }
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

    /// Hold later keystrokes until the helper is raw and the daemon has a session leader.
    private func deliver(_ input: SessionInput, by deadline: DispatchTime) {
        guard !isClosed, exit == nil else {
            awaitingSession = false
            return dropPending()
        }
        let raw = descriptor.use { fd in
            var mode = termios()
            return tcgetattr(fd, &mode) == 0 && mode.c_lflag & tcflag_t(ICANON | ECHO) == 0
        }
        let created = raw == true ? SessionTerminal(record: input.record).created(by: foregroundProcessGroup) : nil
        guard DispatchTime.now() < deadline else {
            dropPending()
            cancelStalledAttachment()
            onFailure("Could not confirm session ownership. Canceling the attachment.")
            // terminate waits for this queue. Keep writes gated until it closes the PTY.
            DispatchQueue.global().async { [self] in terminate(grace: 0.5) }
            return
        }
        guard let created else {
            writeQueue.asyncAfter(deadline: .now() + .milliseconds(25)) { [weak self] in
                self?.deliver(input, by: deadline)
            }
            return
        }
        if created { pending.insert(contentsOf: input.bytes, at: 0) }
        awaitingSession = false
        flush()
    }

    /// login can leave a stuck helper behind on hangup. Only the outer PTY group belongs to this attachment.
    private func cancelStalledAttachment() {
        reapLock.lock()
        defer { reapLock.unlock() }
        guard !isClosed, exit == nil, pid > 1, getsid(pid) == pid, getpgid(pid) == pid else { return }
        killpg(pid, SIGKILL)
    }

    /// Queue bytes for the child, in order. Never blocks the caller, so an
    /// effect callback may call it.
    func write(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        writeQueue.async { [self] in
            guard !isClosed else { return }
            // Dropping the sent half keeps the moves in proportion to the bytes.
            if sent > pending.count / 2 {
                pending.removeFirst(sent)
                sent = 0
            }
            pending.append(contentsOf: bytes)
            flush()
        }
    }

    /// Wait until everything queued so far has been written or dropped.
    func drainWrites() {
        writeQueue.sync {}
        while true {
            let empty = writeQueue.sync { (!awaitingSession && pending.isEmpty) || isClosed }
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
        guard !awaitingSession else { return }
        while !pending.isEmpty {
            if isClosed { return dropPending() }
            let (n, code) = descriptor.use { fd -> (Int, Int32) in
                let n = pending.withUnsafeBytes { Darwin.write(fd, $0.baseAddress! + sent, $0.count - sent) }
                return (n, errno)
            } ?? (0, 0)
            if n > 0 {
                sent += n
                if sent == pending.count { dropPending() }
                continue
            }
            if n < 0 && code == EINTR { continue }
            if n < 0 && code == EAGAIN {
                waitWritable()
                return
            }
            return dropPending()
        }
    }

    private func dropPending() {
        pending.removeAll()
        sent = 0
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
        let code = send(sig)
        if code != 0 { throw VTError.host("kill(\(sig)) failed: errno \(code)") }
    }

    private func send(_ sig: Int32) -> Int32 {
        reapLock.lock()
        defer { reapLock.unlock() }
        return exit == nil && Darwin.kill(pid, sig) != 0 ? errno : 0
    }

    /// The pty's foreground process group, which the reference reads for
    /// process queries.
    var foregroundProcessGroup: pid_t {
        isClosed ? -1 : descriptor.use { yen_vt_pty_foreground($0) } ?? -1
    }

    /// The child reads a line without echo. Nil when the terminal gives no answer.
    var readsPassword: Bool? {
        guard !isClosed else { return nil }
        return descriptor.use(SessionTerminal.readsPassword) ?? nil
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
    private func reap(blocking: Bool) -> ProcessExit? {
        reapLock.lock()
        guard exit == nil else {
            reapLock.unlock()
            return nil
        }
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
        childIsGone.leave()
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

    /// A hangup that arrives between setsid and exec can end the child but miss the
    /// programs it starts, or be lost, so the reference repeats it until the child is
    /// gone (src/termio/Exec.zig killPid). Before setsid the group is still ours.
    private func hangUp() {
        reapLock.lock()
        defer { reapLock.unlock() }
        guard exit == nil else { return }
        let group = getpgid(pid)
        if group > 0, group != getpgrp() { killpg(group, SIGHUP) }
    }

    /// Hang up the child's process group until it is gone, for at most `grace`,
    /// then SIGKILL the recorded pid and reap it. The child's end waits for unread output, so throw that away.
    @discardableResult
    func terminate(grace: TimeInterval = 2) -> ProcessExit? {
        lock.lock()
        let wasClosed = closed
        closed = true
        let reader = readSource
        lock.unlock()
        if !wasClosed {
            startReading()
            if exit == nil {
                sources.enter()
                readQueue.async { [window, sources] in
                    window?.keepNumber()
                    sources.leave()
                }
            }
            reader?.cancel()
            releaseChildSide()
            writeQueue.sync {
                // A cancelled source runs its cancel handler only when it is
                // not suspended.
                writeSource?.cancel()
                if writeSuspended { writeSource?.resume() }
                writeSuspended = false
                writeSource = nil
                dropPending()
            }
            closeWhenSourcesFinish()
        }
        let deadline = Date().addingTimeInterval(grace)
        while true {
            if let done = exit ?? reap(blocking: false) { return done }
            descriptor.use { _ = tcflush($0, TCOFLUSH) }
            if Date() < deadline {
                hangUp()
            } else {
                switch send(SIGKILL) {
                case 0: break
                case ESRCH: return exit
                // Another user's program: only the hangup of the terminal can end it.
                default: readQueue.async { [window] in window?.letGoOfMaster() }
                }
            }
            usleep(10_000)
        }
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
