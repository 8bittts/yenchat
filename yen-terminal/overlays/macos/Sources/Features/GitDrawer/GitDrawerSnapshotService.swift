import Foundation

struct GitDrawerGitCommand: Equatable, Sendable {
    static let mutatingSubcommands: Set<String> = [
        "add", "am", "apply", "bisect", "checkout", "cherry-pick", "clean", "commit",
        "merge", "mv", "pull", "push", "rebase", "reset", "restore", "revert", "rm",
        "stash", "switch", "tag", "worktree",
    ]

    let arguments: [String]

    var subcommand: String? {
        arguments.first
    }

    var isMutating: Bool {
        guard let subcommand else { return true }
        if subcommand == "stash" {
            guard let stashSubcommand = arguments.dropFirst().first else { return true }
            return !["list", "show"].contains(stashSubcommand)
        }
        return Self.mutatingSubcommands.contains(subcommand)
    }

    var isReadOnly: Bool {
        !isMutating
    }
}

struct GitDrawerCommandOutput: Equatable, Sendable {
    let stdout: String
    let stderr: String
    let wasTruncated: Bool
}

enum GitDrawerShellError: Error, Equatable {
    case missingGit
    case mutatingCommandRejected([String])
    case commandFailed(String)
    case timedOut
}

protocol GitDrawerCommandRunning: Sendable {
    func run(
        _ command: GitDrawerGitCommand,
        currentDirectory: String,
        timeout: TimeInterval,
        stdoutLimit: Int,
        stderrLimit: Int
    ) async throws -> GitDrawerCommandOutput
}

struct GitDrawerShellClient: GitDrawerCommandRunning {
    var disableOptionalLocks = false
    var terminationGracePeriod: TimeInterval? = nil
    /// Checked before every run: on a Mac without the developer tools, `/usr/bin/git` is a shim
    /// that opens the install dialog, and the tab sidebar and split labels run git on their own.
    var developerToolsInstalled: @Sendable () -> Bool = { DeveloperToolAvailability.gitIsInstalled() }
    var executableURL: URL = Self.gitExecutableURL

    nonisolated static let defaultTimeout: TimeInterval = 2
    nonisolated static let defaultStdoutLimit = 256 * 1024
    nonisolated static let defaultStderrLimit = 16 * 1024
    nonisolated static let gitExecutableURL = URL(fileURLWithPath: "/usr/bin/git")

    func run(
        _ command: GitDrawerGitCommand,
        currentDirectory: String,
        timeout: TimeInterval = Self.defaultTimeout,
        stdoutLimit: Int = Self.defaultStdoutLimit,
        stderrLimit: Int = Self.defaultStderrLimit
    ) async throws -> GitDrawerCommandOutput {
        guard command.isReadOnly else {
            throw GitDrawerShellError.mutatingCommandRejected(command.arguments)
        }
        guard developerToolsInstalled(),
              FileManager.default.isExecutableFile(atPath: executableURL.path) else {
            throw GitDrawerShellError.missingGit
        }

        // `git diff --no-index` (used to render an untracked file against /dev/null) exits 1 when
        // the inputs differ — which is the normal "here is the diff" case, not a failure.
        let allowedExitCodes: Set<Int32> = command.arguments.contains("--no-index") ? [0, 1] : [0]

        return try await withThrowingTaskGroup(of: GitDrawerCommandOutput.self) { group in
            group.addTask {
                let output = try await BlockingProcessRunner.run(
                    executableURL: executableURL,
                    // A file system monitor is a command the repository can name.
                    arguments: ["-C", currentDirectory, "-c", "core.fsmonitor=false"] + command.arguments,
                    currentDirectory: currentDirectory,
                    environment: nonInteractiveGitEnvironment(),
                    allowedExitCodes: allowedExitCodes,
                    terminationGracePeriod: terminationGracePeriod,
                    stdoutLimit: stdoutLimit,
                    stderrLimit: stderrLimit,
                    toolUnavailable: GitDrawerShellError.missingGit,
                    commandFailed: { GitDrawerShellError.commandFailed($0) }
                )
                return GitDrawerCommandOutput(
                    stdout: output.stdout, stderr: output.stderr,
                    wasTruncated: output.wasTruncated
                )
            }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                throw GitDrawerShellError.timedOut
            }

            let result = try await group.next()
            group.cancelAll()
            return result ?? GitDrawerCommandOutput(stdout: "", stderr: "", wasTruncated: false)
        }
    }

    private func nonInteractiveGitEnvironment() -> [String: String] {
        var environment = ProcessInfo.processInfo.environment
        environment["GIT_TERMINAL_PROMPT"] = "0"
        // A fetch would run the repository's own ssh command.
        environment["GIT_NO_LAZY_FETCH"] = "1"
        if disableOptionalLocks { environment["GIT_OPTIONAL_LOCKS"] = "0" }
        return environment
    }
}

/// Whether a real git is installed, answered without starting a developer-tools shim.
///
/// On a Mac without the Command Line Tools, `/usr/bin/git` is a shim: running it opens the
/// system dialog that offers to install them. The tab sidebar and the split labels run git
/// without the user asking, so `GitDrawerShellClient` asks here before it starts a process.
///
/// The answer comes from file tests only. When `/var/db/xcode_select_link` exists, its target
/// is the active developer directory; otherwise the Command Line Tools, then Xcode. Nothing is
/// cached: every call tests the files again, so tools installed while the app runs are found
/// by the next git run (the sidebar asks every 15 seconds).
enum DeveloperToolAvailability {
    nonisolated static let selectLinkPath = "/var/db/xcode_select_link"
    nonisolated static let fallbackDeveloperDirectories = [
        "/Library/Developer/CommandLineTools",
        "/Applications/Xcode.app/Contents/Developer",
    ]

    nonisolated static func gitIsInstalled(
        selectLink: String = selectLinkPath,
        fallbacks: [String] = fallbackDeveloperDirectories,
        fileManager: FileManager = .default
    ) -> Bool {
        developerDirectories(selectLink: selectLink, fallbacks: fallbacks, fileManager: fileManager)
            .contains { fileManager.isExecutableFile(atPath: $0 + "/usr/bin/git") }
    }

    /// The selected developer directory when `xcode-select` set one, else the fallbacks in order.
    nonisolated static func developerDirectories(
        selectLink: String,
        fallbacks: [String],
        fileManager: FileManager
    ) -> [String] {
        guard let target = try? fileManager.destinationOfSymbolicLink(atPath: selectLink) else {
            return fallbacks
        }
        if target.hasPrefix("/") { return [target] }
        return [(selectLink as NSString).deletingLastPathComponent + "/" + target]
    }
}
