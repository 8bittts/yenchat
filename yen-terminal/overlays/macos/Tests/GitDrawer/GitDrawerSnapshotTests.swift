import Foundation
import Testing
@testable import YEN

struct GitDrawerSnapshotParserTests {
    @Test func porcelainV2PreservesUnusualPathsAndSubmoduleModes() throws {
        let status = try #require(GitStatusPorcelainV2(joinedNul([
            "# branch.oid abc1234", "# branch.head main", "# branch.upstream origin/main",
            "# branch.ab +3 -2", "# future.header ignored",
            "2 R. N... 100644 100644 100644 abc def R100 new\tname\nwith spaces",
            "# branch.head fake-branch",
            "1 .M S.M. 160000 160000 160000 abc def nested/module",
            "1 D. N... 160000 000000 000000 abc def deleted-module",
            "u UU N... 100644 100644 100644 100644 abc def ghi conflicted file",
            "? new\nfile",
        ])))
        #expect(status.head == "main")
        #expect(status.upstream == "origin/main")
        #expect(status.ahead == 3 && status.behind == 2)
        #expect(status.entries.count == 5)
        #expect(status.entries[0].path == "new\tname\nwith spaces")
        #expect(status.entries[0].oldPath == "# branch.head fake-branch")
        #expect(status.entries[1].isSubmodule)
        #expect(status.entries[2].isSubmodule)
        #expect(status.entries[3].code == "UU")
        #expect(status.entries[4].path == "new\nfile")
    }

    @Test func porcelainV2RejectsIncompleteStatusInsteadOfReportingClean() {
        #expect(GitStatusPorcelainV2("") == nil)
        #expect(GitStatusPorcelainV2("# branch.head main\0") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main\0# branch.ab +0 -9223372036854775809\0") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main\02 R. N... 100644 100644 100644 abc def R100 dest\0") == nil)
    }

    @Test func commandPlanRejectsMutatingGitSubcommands() {
        #expect(!GitDrawerGitCommand(arguments: ["status", "--porcelain=v2"]).isMutating)
        #expect(GitDrawerGitCommand(arguments: ["add", "."]).isMutating)
        #expect(GitDrawerGitCommand(arguments: ["commit", "-m", "msg"]).isMutating)
        #expect(!GitDrawerGitCommand(arguments: ["stash", "show", "--include-untracked", "--name-status", "-z", "stash@{0}"]).isMutating)
        #expect(GitDrawerGitCommand(arguments: ["stash", "push"]).isMutating)
        #expect(GitDrawerGitCommand(arguments: ["reset", "--hard"]).isMutating)
    }

    /// On a Mac without the developer tools `/usr/bin/git` is a shim that opens the install
    /// dialog, so the client must start no process at all when the tools are absent.
    @Test func shellClientStartsGitOnlyWhenTheDeveloperToolsAreInstalled() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let marker = directory.appendingPathComponent("started")
        let recorder = directory.appendingPathComponent("git")
        try "#!/bin/sh\n: > '\(marker.path)'\nprintf 'false\\n'\n"
            .write(to: recorder, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: recorder.path)
        let command = GitDrawerGitCommand(arguments: ["rev-parse", "--is-bare-repository"])

        let absent = GitDrawerShellClient(developerToolsInstalled: { false }, executableURL: recorder)
        await #expect(throws: GitDrawerShellError.missingGit) {
            try await absent.run(command, currentDirectory: directory.path, timeout: 10,
                stdoutLimit: 1024, stderrLimit: 1024)
        }
        #expect(!FileManager.default.fileExists(atPath: marker.path))

        let present = GitDrawerShellClient(developerToolsInstalled: { true }, executableURL: recorder)
        let output = try await present.run(command, currentDirectory: directory.path, timeout: 10,
            stdoutLimit: 1024, stderrLimit: 1024)
        #expect(output.stdout == "false\n")
        #expect(FileManager.default.fileExists(atPath: marker.path))
    }

    /// The availability answer comes from file tests in the order `xcode-select` resolves the
    /// active developer directory, and a directory without git is never taken as installed.
    @Test func developerToolAvailabilityFollowsTheSelectedDirectory() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        func developerDirectory(_ name: String, withGit: Bool) throws -> String {
            let bin = root.appendingPathComponent(name).appendingPathComponent("usr/bin")
            try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
            if withGit {
                let git = bin.appendingPathComponent("git")
                try "#!/bin/sh\n".write(to: git, atomically: true, encoding: .utf8)
                try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: git.path)
            }
            return root.appendingPathComponent(name).path
        }
        let empty = try developerDirectory("Empty", withGit: false)
        let tools = try developerDirectory("Tools", withGit: true)
        let link = root.appendingPathComponent("xcode_select_link").path
        let missingLink = root.appendingPathComponent("no_link").path

        #expect(!DeveloperToolAvailability.gitIsInstalled(selectLink: missingLink, fallbacks: [empty]))
        #expect(DeveloperToolAvailability.gitIsInstalled(selectLink: missingLink, fallbacks: [empty, tools]))
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: empty)
        #expect(!DeveloperToolAvailability.gitIsInstalled(selectLink: link, fallbacks: [tools]))
        try FileManager.default.removeItem(atPath: link)
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: "Tools")
        #expect(DeveloperToolAvailability.gitIsInstalled(selectLink: link, fallbacks: [empty]))
    }
}

private func joinedNul(_ fields: [String]) -> String {
    fields.joined(separator: "\0") + "\0"
}
