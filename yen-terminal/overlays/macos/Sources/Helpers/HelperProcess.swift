import Foundation

/// Runs a short-lived helper (git, the Tailscale CLI, the bundled `yen`, the
/// reaper's `zmx`, Claude Code's usage fetch) with a deadline.
///
/// No thread waits for the helper: its output, its exit and its deadline arrive
/// on one queue, which also owns the state. Cancelling the caller's task signals
/// the helper at once, so it also ends when YEN quits right after.
enum HelperProcess {
    struct Outcome: Equatable, Sendable {
        /// The exit status, or nil when the process did not start, was stopped
        /// at the deadline or ended by a signal.
        let status: Int32?
        let stdout: Data
        let timedOut: Bool
        /// The helper printed more than `outputLimit`.
        var wasTruncated = false
    }

    /// Variables a helper must not inherit. An app launched from a persistent
    /// pane carries that pane's zmx session, and a zmx client would treat its
    /// own work as nested in it.
    nonisolated static func environment(
        _ environment: [String: String] = ProcessInfo.processInfo.environment,
        adding extra: [String: String] = [:]
    ) -> [String: String] {
        environment
            .filter { !$0.key.hasPrefix("ZMX_") }
            .merging(extra) { _, new in new }
    }

    /// A helper that ignores the first signal gets SIGKILL after `grace`.
    nonisolated static func run(
        _ path: String,
        _ arguments: [String],
        environment: [String: String],
        directory: URL? = nil,
        input: Data? = nil,
        outputLimit: Int = .max,
        timeout: Duration,
        grace: Duration = .seconds(1)
    ) async -> Outcome {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = arguments
        process.environment = environment
        // Without one, the helper starts in the app's working folder.
        if let directory { process.currentDirectoryURL = directory }
        let run = Run(process, outputLimit: outputLimit, grace: grace)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { run.start($0, input: input, timeout: timeout) }
        } onCancel: {
            run.cancel()
        }
    }

    nonisolated private final class Run: @unchecked Sendable {
        private let queue = DispatchQueue(label: "com.yenchat.yen.helper-process", qos: .utility)
        private let process: Process
        private let output = Pipe()
        private let outputLimit: Int
        private let grace: Duration
        private var continuation: CheckedContinuation<Outcome, Never>?
        private var reader: DispatchIO?
        private var stdout = Data()
        private var wasTruncated = false
        private var outputEnded = false
        private var exited = false
        private var timedOut = false
        /// Guards `cancelled` against the start. The cancelling thread cannot wait for
        /// the queue, because `finish` resumes the task there.
        private let startLock = NSLock()
        private var cancelled = false

        init(_ process: Process, outputLimit: Int, grace: Duration) {
            self.process = process
            self.outputLimit = outputLimit
            self.grace = grace
        }

        func start(_ caller: CheckedContinuation<Outcome, Never>, input: Data?, timeout: Duration) {
            queue.async { [self] in
                continuation = caller
                let stdin = input.map { _ in Pipe() }
                process.standardInput = stdin ?? FileHandle.nullDevice
                process.standardOutput = output
                process.standardError = FileHandle.nullDevice
                process.terminationHandler = { [self] _ in queue.async { self.didExit() } }
                do {
                    try startLock.withLock {
                        guard !cancelled else { throw CancellationError() }
                        try process.run()
                    }
                } catch { return finish() }
                readOutput()
                if let input, let stdin { write(input, to: stdin.fileHandleForWriting) }
                queue.asyncAfter(deadline: .now() + timeout / .seconds(1)) { [weak self] in
                    guard let self, process.isRunning else { return }
                    timedOut = true
                    stop()
                }
            }
        }

        func cancel() {
            startLock.withLock { cancelled = true }
            stop()
        }

        /// Runs on the queue or on the thread that cancels.
        private func stop() {
            guard process.isRunning else { return }
            process.terminate()
            queue.asyncAfter(deadline: .now() + grace / .seconds(1)) { [self] in
                if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            }
        }

        private func readOutput() {
            // The pipe closes its descriptor only after the reader has let go of it.
            let reader = DispatchIO(type: .stream, fileDescriptor: output.fileHandleForReading.fileDescriptor,
                                    queue: queue) { [output] _ in try? output.fileHandleForReading.close() }
            reader.setLimit(lowWater: 1)
            reader.read(offset: 0, length: .max, queue: queue) { [self] done, chunk, _ in
                chunk?.enumerateBytes { bytes, _, _ in
                    let room = outputLimit - stdout.count
                    stdout.append(contentsOf: bytes.prefix(room))
                    wasTruncated = wasTruncated || bytes.count > room
                }
                guard done else { return }
                outputEnded = true
                if exited { finish() }
            }
            self.reader = reader
        }

        private func write(_ input: Data, to writer: FileHandle) {
            // A helper that exits without reading must cost a failed write, never a SIGPIPE for the app.
            _ = fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1)
            let bytes = input.withUnsafeBytes { DispatchData(bytes: $0) }
            DispatchIO.write(toFileDescriptor: writer.fileDescriptor, data: bytes, runningHandlerOn: queue) { _, _ in
                try? writer.close()
            }
        }

        private func didExit() {
            exited = true
            guard !outputEnded else { return finish() }
            // A grandchild (ssh under the CLI) can hold the pipe open past its
            // parent; give it a moment, then stop reading.
            queue.asyncAfter(deadline: .now() + (timedOut ? 0.5 : 2)) { [self] in finish() }
        }

        private func finish() {
            guard let continuation else { return }
            self.continuation = nil
            reader?.close(flags: .stop)
            process.terminationHandler = nil
            let status = exited && !timedOut && process.terminationReason == .exit ? process.terminationStatus : nil
            continuation.resume(returning: Outcome(status: status, stdout: stdout, timedOut: timedOut, wasTruncated: wasTruncated))
        }
    }
}
