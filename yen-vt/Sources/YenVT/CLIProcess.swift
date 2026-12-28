import Foundation

/// A system call that failed, with the engine's name for its error.
struct CLISystemFailure: Error {
    let name: String

    init(_ code: Int32) {
        name = switch code {
        case ENOENT: "FileNotFound"
        case ENOTDIR: "NotDir"
        case EISDIR: "IsDir"
        case EACCES: "AccessDenied"
        case EPERM: "PermissionDenied"
        case EROFS: "ReadOnlyFileSystem"
        case ENOSPC: "NoSpaceLeft"
        case ENOEXEC, EBADEXEC, EBADARCH, EINVAL: "InvalidExe"
        default: "Unexpected"
        }
    }

    init(_ name: String) { self.name = name }
}

/// Runs another program and waits for its end.
struct CLIProcess {
    enum Role {
        /// It uses the terminal in place of this program.
        case session
        /// It gets this input. Only `showsOutput` lets its output through.
        case reader([UInt8], showsOutput: Bool)
        /// Only its output counts.
        case answer
    }

    let system: CLISystem
    var environment: [String: String]

    init(_ system: CLISystem) {
        self.system = system
        environment = system.environment
    }

    /// The status is 128 and more for a signal, as in a shell.
    func run(_ command: [String], as role: Role) throws(CLISystemFailure) -> (status: Int32, output: [UInt8]) {
        var streams = (input: system.input, output: system.output, error: system.error)
        let null = open("/dev/null", O_RDWR | O_CLOEXEC)
        var ends: [Int32] = [-1, -1]
        defer { close(null) }
        if case .session = role {} else {
            guard pipe(&ends) == 0 else { throw CLISystemFailure(errno) }
            ends.forEach { _ = fcntl($0, F_SETFD, FD_CLOEXEC) }
        }
        switch role {
        case .session: break
        case .reader(_, let showsOutput):
            streams.input = ends[0]
            if !showsOutput { streams.output = null }
        case .answer: streams = (null, ends[1], null)
        }
        let child: pid_t
        do { child = try start(command, streams) } catch {
            ends.forEach { close($0) }
            throw error
        }
        var output: [UInt8] = []
        switch role {
        case .session: break
        case .reader(let bytes, _):
            close(ends[0])
            // The program can end before it reads everything.
            let previous = signal(SIGPIPE, SIG_IGN)
            CLISystem.write(bytes, to: ends[1])
            signal(SIGPIPE, previous)
            close(ends[1])
        case .answer:
            close(ends[1])
            output = (try? FileHandle(fileDescriptor: ends[0], closeOnDealloc: true).readToEnd()).map { Array($0) } ?? []
        }
        var status: Int32 = 0
        while waitpid(child, &status, 0) < 0 && errno == EINTR {}
        return (status & 0x7f == 0 ? status >> 8 & 0xff : 128 + status & 0x7f, output)
    }

    private func start(
        _ command: [String], _ streams: (input: Int32, output: Int32, error: Int32)
    ) throws(CLISystemFailure) -> pid_t {
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        for (from, target) in [(streams.input, STDIN_FILENO), (streams.output, STDOUT_FILENO), (streams.error, STDERR_FILENO)] {
            posix_spawn_file_actions_adddup2(&actions, from, target)
        }
        var arguments = command.map { strdup($0) } + [nil]
        var variables = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { (arguments + variables).forEach { free($0) } }
        var failure = ENOENT
        for path in candidates(command[0]) {
            var child: pid_t = 0
            let code = posix_spawn(&child, path, &actions, nil, &arguments, &variables)
            if code == 0 { return child }
            if code != ENOENT && code != ENOTDIR { failure = code }
        }
        throw CLISystemFailure(failure)
    }

    private func candidates(_ program: String) -> [String] {
        guard !program.contains("/") else { return [program] }
        let folders = system.environment["PATH"] ?? "/usr/local/bin:/bin:/usr/bin"
        return folders.split(separator: ":").map { "\($0)/\(program)" }
    }
}
