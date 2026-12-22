import Foundation

struct BlockingProcessOutput: Sendable {
    let stdout: String
    let stderr: String
    let terminationStatus: Int32
    var wasTruncated = false
}

enum BlockingProcessRunner {
    static func run<Failure: Error>(
        executableURL: URL,
        arguments: [String],
        currentDirectory: String,
        environment: [String: String]? = nil,
        terminationGracePeriod: TimeInterval? = nil,
        stdoutLimit: Int? = nil,
        stderrLimit: Int? = nil,
        toolUnavailable: @autoclosure @escaping @Sendable () -> Failure,
        commandFailed: @escaping @Sendable (String) -> Failure
    ) async throws -> BlockingProcessOutput {
        let processBox = ProcessBox(terminationGracePeriod: terminationGracePeriod)
        let output = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let process = Process()
                process.executableURL = executableURL
                process.arguments = arguments
                process.currentDirectoryURL = URL(fileURLWithPath: currentDirectory)
                if let environment { process.environment = environment }
                let capture = ProcessCapture(
                    process: process, processBox: processBox,
                    stdoutLimit: stdoutLimit, stderrLimit: stderrLimit,
                    continuation: continuation)
                capture.installHandlers()
                do {
                    try processBox.launch(process)
                } catch is CancellationError {
                    capture.fail(CancellationError())
                } catch {
                    capture.fail(toolUnavailable())
                }
            }
        } onCancel: {
            processBox.terminate()
        }
        guard output.terminationStatus == 0 else {
            let stderr = output.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
            let stdout = output.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
            throw commandFailed(stderr.isEmpty ? stdout : stderr)
        }
        return output
    }
}

private struct CapturedBytes {
    var data = Data()
    var truncated = false
    let limit: Int?

    mutating func append(_ chunk: Data) {
        let available = limit.map { max(0, $0 - data.count) } ?? chunk.count
        data.append(chunk.prefix(available))
        truncated = truncated || chunk.count > available
    }
}

/// Completion waits for process termination AND both EOFs.
/// A termination callback can arrive before the last output callback.
private final class ProcessCapture: @unchecked Sendable {
    private let lock = NSLock()
    private let process: Process
    private let processBox: ProcessBox
    private let stdoutPipe = Pipe()
    private let stderrPipe = Pipe()
    private var stdout: CapturedBytes
    private var stderr: CapturedBytes
    private var pendingIO = 2
    private var status: Int32?
    private var continuation: CheckedContinuation<BlockingProcessOutput, Error>?

    init(process: Process, processBox: ProcessBox,
         stdoutLimit: Int?, stderrLimit: Int?,
         continuation: CheckedContinuation<BlockingProcessOutput, Error>) {
        self.process = process
        self.processBox = processBox
        self.continuation = continuation
        stdout = CapturedBytes(limit: stdoutLimit)
        stderr = CapturedBytes(limit: stderrLimit)
        process.standardOutput = stdoutPipe
        process.standardError = stderrPipe
    }

    func installHandlers() {
        stdoutPipe.fileHandleForReading.readabilityHandler = { [self] in read($0, isStdout: true) }
        stderrPipe.fileHandleForReading.readabilityHandler = { [self] in read($0, isStdout: false) }
        process.terminationHandler = { [self] process in
            lock.lock()
            status = process.terminationStatus
            lock.unlock()
            finishIfReady()
        }
    }

    private func read(_ handle: FileHandle, isStdout: Bool) {
        do {
            let chunk = try handle.read(upToCount: 64 * 1024) ?? Data()
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                try? handle.close()
                finishedIO()
            } else {
                lock.lock()
                if isStdout { stdout.append(chunk) } else { stderr.append(chunk) }
                lock.unlock()
            }
        } catch {
            processBox.terminate()
            fail(error)
        }
    }

    private func finishedIO() {
        lock.lock()
        pendingIO -= 1
        lock.unlock()
        finishIfReady()
    }

    private func finishIfReady() {
        lock.lock()
        guard pendingIO == 0, let status, let continuation else {
            lock.unlock()
            return
        }
        self.continuation = nil
        let stdout = self.stdout
        let stderr = self.stderr
        lock.unlock()
        cleanup()
        continuation.resume(returning: BlockingProcessOutput(
            stdout: String(decoding: stdout.data, as: UTF8.self),
            stderr: String(decoding: stderr.data, as: UTF8.self),
            terminationStatus: status, wasTruncated: stdout.truncated || stderr.truncated))
    }

    func fail(_ error: Error) {
        lock.lock()
        let continuation = self.continuation
        self.continuation = nil
        lock.unlock()
        guard let continuation else { return }
        cleanup()
        continuation.resume(throwing: error)
    }

    private func cleanup() {
        process.terminationHandler = nil
        stdoutPipe.fileHandleForReading.readabilityHandler = nil
        stderrPipe.fileHandleForReading.readabilityHandler = nil
        try? stdoutPipe.fileHandleForReading.close()
        try? stderrPipe.fileHandleForReading.close()
        try? stdoutPipe.fileHandleForWriting.close()
        try? stderrPipe.fileHandleForWriting.close()
        // Preserve any scheduled termination escalation after an I/O failure.
        if !process.isRunning { processBox.clear(process) }
    }
}

private final class ProcessBox: @unchecked Sendable {
    private let lock = NSLock()
    private var process: Process?
    private var cancellationRequested = false
    private let terminationGracePeriod: TimeInterval?

    init(terminationGracePeriod: TimeInterval?) {
        self.terminationGracePeriod = terminationGracePeriod
    }

    /// Atomically checks the cancellation latch and launches the process while
    /// holding the same lock used by `terminate()`. Cancellation therefore either
    /// wins before spawn, or waits for `run()` to return and immediately terminates
    /// the now-running process; there is no store-before-run race window.
    func launch(_ process: Process) throws {
        lock.lock()
        defer { lock.unlock() }

        guard !cancellationRequested else {
            throw CancellationError()
        }

        try process.run()
        self.process = process
    }

    func clear(_ process: Process) {
        lock.lock()
        if self.process === process {
            self.process = nil
        }
        lock.unlock()
    }

    func terminate() {
        lock.lock()
        cancellationRequested = true
        let process = self.process
        lock.unlock()

        guard let process, process.isRunning else { return }
        process.terminate()
        if let terminationGracePeriod {
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + terminationGracePeriod) {
                self.killIfStillRunning(process)
            }
        }
    }

    private func killIfStillRunning(_ candidate: Process) {
        lock.lock()
        defer { lock.unlock() }
        guard process === candidate, candidate.isRunning else { return }
        kill(candidate.processIdentifier, SIGKILL)
    }
}
