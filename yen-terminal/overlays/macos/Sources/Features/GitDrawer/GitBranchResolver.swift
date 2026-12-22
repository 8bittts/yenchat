import Foundation

enum GitBranchResolver {
    static func resolve<Runner: GitDrawerCommandRunning>(
        in workingDirectory: String,
        runner: Runner
    ) async -> String? {
        if let symbolic = await optionalLine(
            ["symbolic-ref", "--quiet", "--short", "HEAD"],
            in: workingDirectory,
            runner: runner
        ) {
            return symbolic
        }
        return await detached(in: workingDirectory, runner: runner)
    }

    static func detached<Runner: GitDrawerCommandRunning>(
        in workingDirectory: String, runner: Runner
    ) async -> String? {
        if let shortHead = await optionalLine(
            ["rev-parse", "--short", "HEAD"],
            in: workingDirectory,
            runner: runner
        ) {
            return "detached@\(shortHead)"
        }
        return nil
    }

    private static func optionalLine<Runner: GitDrawerCommandRunning>(
        _ arguments: [String],
        in workingDirectory: String,
        runner: Runner
    ) async -> String? {
        do {
            let output = try await runner.run(
                GitDrawerGitCommand(arguments: arguments),
                currentDirectory: workingDirectory,
                timeout: GitDrawerShellClient.defaultTimeout,
                stdoutLimit: 8 * 1024,
                stderrLimit: 4 * 1024
            )
            let trimmed = output.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        } catch {
            return nil
        }
    }
}

/// `git status` runs the clean and process filters it is configured with. The sidebar reads
/// a folder as soon as a pane is in it, so a filter the repository brings must not run; one
/// from the user's own configuration, such as Git LFS, may.
enum GitRepositoryFilters {
    static let arguments = ["config", "--list", "--show-scope", "--name-only", "-z"]

    /// True as well when git cannot answer.
    static func mayRun<Runner: GitDrawerCommandRunning>(
        in workingDirectory: String, runner: Runner
    ) async -> Bool {
        guard let output = try? await runner.run(
            GitDrawerGitCommand(arguments: arguments),
            currentDirectory: workingDirectory,
            timeout: GitDrawerShellClient.defaultTimeout,
            stdoutLimit: GitDrawerShellClient.defaultStdoutLimit,
            stderrLimit: GitDrawerShellClient.defaultStderrLimit
        ), !output.wasTruncated else { return true }
        let fields = output.stdout.split(separator: "\0", omittingEmptySubsequences: false)
        return zip(fields, fields.dropFirst()).contains { scope, key in
            (scope == "local" || scope == "worktree") && mayNameProgram(key)
        }
    }

    /// git prints a key's section and name in lower case and keeps the filter's name as written.
    /// Bytes are compared, because a name can join the dot beside it into one Character.
    private static func mayNameProgram(_ key: Substring) -> Bool {
        let key = key.utf8
        if key.starts(with: "filter.".utf8) { return true }
        guard key.starts(with: "lfs.".utf8) else { return false }
        // The user's own Git LFS filter runs the program in lfs.extension.<name>.clean.
        // Only the keys Git LFS itself writes to a repository are known to name none.
        if key.elementsEqual("lfs.repositoryformatversion".utf8) { return false }
        return !key.starts(with: "lfs.http".utf8)
            || ![".access", ".locksverify"].contains { key.suffix($0.utf8.count).elementsEqual($0.utf8) }
    }
}

/// One NUL-delimited status response supplies branch metadata and changed-file state.
struct GitStatusPorcelainV2: Sendable {
    static let arguments = ["status", "--porcelain=v2", "-z", "--branch"]
    let head: String
    let ahead: Int
    let behind: Int
    let dirty: Bool
    var isDetached: Bool { head == "(detached)" }

    init?(_ output: String) {
        guard output.hasSuffix("\0") else { return nil }
        var tokens = output.split(separator: "\0").makeIterator()
        var headers: [String: String] = [:]
        var dirty = false
        while let token = tokens.next() {
            switch token.prefix(2) {
            case "# ":
                let parts = token.dropFirst(2).split(separator: " ", maxSplits: 1)
                if parts.count == 2 { headers[String(parts[0])] = String(parts[1]) }
            case "1 ", "u ", "? ":
                dirty = true
            case "2 ":
                // A rename's old path follows as its own field and may look like anything.
                guard tokens.next() != nil else { return nil }
                dirty = true
            default:
                return nil
            }
        }
        guard let head = headers["branch.head"], !head.isEmpty, headers["branch.oid"] != nil else { return nil }
        self.head = head
        self.dirty = dirty
        guard let countHeader = headers["branch.ab"] else {
            ahead = 0
            behind = 0
            return
        }
        let counts = countHeader.split(separator: " ")
        guard counts.count == 2, counts[0].hasPrefix("+"), counts[1].hasPrefix("-"),
              let ahead = Int(counts[0].dropFirst()), ahead >= 0,
              let behind = Int(counts[1].dropFirst()), behind >= 0 else { return nil }
        self.ahead = ahead
        self.behind = behind
    }
}
