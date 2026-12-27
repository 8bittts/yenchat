import Foundation

extension CLISystem {
    /// Shows a long text through `$YEN_PAGER`, `$PAGER` or `less` on a terminal. An empty variable turns that off.
    func page(_ bytes: [UInt8], paging: Bool) {
        let command = environment["YEN_PAGER"] ?? environment["PAGER"] ?? "less"
        guard paging, isatty(STDOUT_FILENO) == 1, !command.isEmpty, pipe(bytes, to: command) else {
            writeOutput(bytes)
            return
        }
    }

    private func pipe(_ bytes: [UInt8], to command: String) -> Bool {
        var ends: [Int32] = [0, 0]
        guard Darwin.pipe(&ends) == 0 else { return false }
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_adddup2(&actions, ends[0], STDIN_FILENO)
        posix_spawn_file_actions_addclose(&actions, ends[0])
        posix_spawn_file_actions_addclose(&actions, ends[1])
        var child: pid_t = 0
        var arguments = [strdup(command), nil]
        defer { free(arguments[0]) }
        let started = posix_spawnp(&child, command, &actions, nil, &arguments, environ) == 0
        close(ends[0])
        guard started else {
            close(ends[1])
            return false
        }
        // The user can leave the pager before it reads everything.
        let previous = signal(SIGPIPE, SIG_IGN)
        Self.write(bytes, to: ends[1])
        close(ends[1])
        var status: Int32 = 0
        while waitpid(child, &status, 0) < 0 && errno == EINTR {}
        signal(SIGPIPE, previous)
        return true
    }
}
