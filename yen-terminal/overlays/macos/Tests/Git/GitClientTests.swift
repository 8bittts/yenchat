import Foundation
import Testing
@testable import YEN

struct GitClientTests {
    @Test func porcelainV2ReadsTheBranchPastUnusualPaths() throws {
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
        #expect(status.ahead == 3 && status.behind == 2)
        #expect(status.dirty)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main\0")?.dirty == false)
    }

    @Test func porcelainV2RejectsIncompleteStatusInsteadOfReportingClean() {
        #expect(GitStatusPorcelainV2("") == nil)
        #expect(GitStatusPorcelainV2("# branch.head main\0") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main\0# branch.ab +0 -9223372036854775809\0") == nil)
        #expect(GitStatusPorcelainV2("# branch.oid abc\0# branch.head main\02 R. N... 100644 100644 100644 abc def R100 dest\0") == nil)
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
        let query = ["rev-parse", "--is-bare-repository"]

        let absent = GitClient(developerToolsInstalled: { false }, executable: recorder.path)
        #expect(await absent.run(query, in: directory.path) == nil)
        #expect(!FileManager.default.fileExists(atPath: marker.path))

        let present = GitClient(developerToolsInstalled: { true }, executable: recorder.path)
        #expect(await present.run(query, in: directory.path) == "false\n")
        #expect(FileManager.default.fileExists(atPath: marker.path))
    }

    /// A part of an answer would show a clean branch for a changed one, so there is none.
    @Test(arguments: ["printf main; exit 1", "head -c 262145 /dev/zero", "trap '' TERM; printf main; while :; do :; done"])
    func aQueryThatFailsPrintsTooMuchOrHangsGivesNoAnswer(script: String) async throws {
        let git = FileManager.default.temporaryDirectory.appendingPathComponent("yen-git-\(UUID().uuidString)")
        try "#!/bin/sh\n\(script)\n".write(to: git, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: git) }
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: git.path)
        let client = GitClient(developerToolsInstalled: { true }, executable: git.path)
        #expect(await client.run([], in: "/") == nil)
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
