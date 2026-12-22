import Darwin
import Foundation
import Testing
@testable import YEN

// The app keeps the session directory private: it never opens it further,
// never follows a symlink and never stops on a failed change
// (_docs/01-architecture.md -> Persistent sessions; _docs/04-security.md ->
// What the session directory exposes).

@Suite(.serialized)
struct SessionDirectoryRepairTests {
    /// Runs `body` with a session directory, `logs/` and `bin/` of these modes,
    /// under a short scratch path that is never the user's state.
    private func withSessionDirectory(directory: mode_t, logs: mode_t, bin: mode_t, _ body: (String) throws -> Void) throws {
        let root = "/tmp/ydr-\(UUID().uuidString.prefix(8))"
        let path = root + "/zmx"
        defer {
            for name in ["", "/logs", "/bin"] {
                lchflags(path + name, 0)
                lchmod(path + name, 0o700)
            }
            try? FileManager.default.removeItem(atPath: root)
        }
        for name in ["/logs", "/bin"] {
            try FileManager.default.createDirectory(atPath: path + name, withIntermediateDirectories: true)
        }
        chmod(path + "/logs", logs)
        chmod(path + "/bin", bin)
        chmod(path, directory)
        try body(path)
    }

    private func mode(_ path: String) -> Int? {
        (try? FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? NSNumber)?.intValue
    }

    @Test func onlyGroupAndOtherAccessIsRemoved() throws {
        try withSessionDirectory(directory: 0o750, logs: 0o000, bin: 0o570) { path in
            PersistentSessions.secureSocketDirectory(path)
            #expect(mode(path) == 0o700)
            // A deliberately locked directory stays locked, and owner bits are never added.
            #expect(mode(path + "/logs") == 0o000)
            #expect(mode(path + "/bin") == 0o500)
        }
    }

    @Test func aChangeThatFailsLeavesThatDirectoryAndRepairsTheRest() throws {
        try withSessionDirectory(directory: 0o750, logs: 0o750, bin: 0o750) { path in
            // An immutable directory refuses fchmod, even from its owner.
            try #require(chflags(path + "/logs", UInt32(UF_IMMUTABLE)) == 0)
            PersistentSessions.secureSocketDirectory(path)
            #expect(mode(path) == 0o700)
            #expect(mode(path + "/logs") == 0o750)
            #expect(mode(path + "/bin") == 0o700)
        }
    }

    @Test func theRepairNeverFollowsASymlinkAndCreatesNothing() throws {
        try withSessionDirectory(directory: 0o755, logs: 0o755, bin: 0o755) { path in
            let elsewhere = path + "/elsewhere"
            try FileManager.default.createDirectory(atPath: elsewhere, withIntermediateDirectories: true)
            chmod(elsewhere, 0o755)
            // The session directory itself is a symlink: leave both alone.
            try FileManager.default.createSymbolicLink(atPath: path + "/linked", withDestinationPath: elsewhere)
            PersistentSessions.secureSocketDirectory(path + "/linked")
            #expect(mode(elsewhere) == 0o755)
            // logs/ is a symlink inside a real directory: repair the directory only.
            try FileManager.default.removeItem(atPath: path + "/logs")
            try FileManager.default.createSymbolicLink(atPath: path + "/logs", withDestinationPath: elsewhere)
            PersistentSessions.secureSocketDirectory(path)
            #expect(mode(path) == 0o700)
            #expect(mode(elsewhere) == 0o755)
            // A missing directory is not an error.
            PersistentSessions.secureSocketDirectory(path + "/missing")
            #expect(!FileManager.default.fileExists(atPath: path + "/missing"))
        }
    }

    @Test func claimingAPaneLeavesAPrivateDirectory() throws {
        try withSessionDirectory(directory: 0o750, logs: 0o750, bin: 0o750) { path in
            let owner = PersistentSessions.Owner(bundleIdentifier: "com.yenchat.yen", bundlePath: "/Applications/YEN.app", processID: 4001)
            PersistentSessions.claim(UUID(), socketDirectory: path, owner: owner)
            #expect(mode(path) == 0o700)
            #expect(mode(path + "/logs") == 0o700)

            PersistentSessions.claim(UUID(), socketDirectory: path + "/new", owner: owner)
            #expect(mode(path + "/new") == 0o700)
        }
    }
}
