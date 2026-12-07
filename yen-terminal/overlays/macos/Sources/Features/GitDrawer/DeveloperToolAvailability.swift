#if os(macOS)
import Foundation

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
#endif
