import Foundation

protocol GitRunning: Sendable {
    /// The whole output of a short read-only query, or nil when git is absent, fails, takes
    /// too long or prints too much.
    func run(_ arguments: [String], in directory: String) async -> String?
}

struct GitClient: GitRunning {
    /// Checked before every run: on a Mac without the developer tools, `/usr/bin/git` is a shim
    /// that opens the install dialog, and the tab sidebar and split labels run git on their own.
    var developerToolsInstalled: @Sendable () -> Bool = { DeveloperToolAvailability.gitIsInstalled() }
    var executable = Self.git

    nonisolated static let git = "/usr/bin/git"

    func run(_ arguments: [String], in directory: String) async -> String? {
        guard developerToolsInstalled(), FileManager.default.isExecutableFile(atPath: executable) else { return nil }
        let outcome = await HelperProcess.run(
            executable,
            // A file system monitor is a command the repository can name.
            ["-C", directory, "-c", "core.fsmonitor=false"] + arguments,
            environment: HelperProcess.environment(adding: [
                "GIT_TERMINAL_PROMPT": "0",
                "GIT_OPTIONAL_LOCKS": "0",
                // A fetch would run the repository's own ssh command.
                "GIT_NO_LAZY_FETCH": "1",
            ]),
            directory: URL(fileURLWithPath: directory),
            outputLimit: 256 * 1024, timeout: .seconds(2), grace: .milliseconds(200)
        )
        guard outcome.status == 0, !outcome.wasTruncated else { return nil }
        return String(decoding: outcome.stdout, as: UTF8.self)
    }
}

/// Whether a real git is installed, answered without starting a developer-tools shim.
///
/// On a Mac without the Command Line Tools, `/usr/bin/git` is a shim: running it opens the
/// system dialog that offers to install them. The tab sidebar and the split labels run git
/// without the user asking, so `GitClient` asks here before it starts a process.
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
