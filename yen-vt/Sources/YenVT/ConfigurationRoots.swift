import Foundation

/// The macOS host selects a file or the default directories once. Full reloads reopen the files.
struct ConfigurationRoots: Sendable {
    private enum Selection: Sendable {
        case file([UInt8])
        case defaults(xdg: String, support: String)
    }

    private let selection: Selection
    private let home: [UInt8]

    init(environment: [String: String], homeDirectory: String,
         applicationSupportDirectory: String, bundleIdentifier: String?) {
        let release = "com.yenchat.yen"
        let engineHome = environment["HOME"] ?? homeDirectory
        home = Array(engineHome.utf8)

        if let path = environment["YEN_CONFIG_PATH"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !path.isEmpty {
            selection = .file(Array(path.utf8))
        } else if bundleIdentifier == release {
            let xdg = environment["XDG_CONFIG_HOME"] ?? ""
            let base = xdg.isEmpty ? Self.directory(engineHome) + ".config" : xdg
            selection = .defaults(xdg: Self.directory(base) + "yen",
                                  support: Self.directory(applicationSupportDirectory) + release)
        } else {
            // Other bundles pass the Settings file explicitly, bypassing engine discovery.
            let support = Self.directory(homeDirectory) + "Library/Application Support/"
            selection = .file(Array((support + (bundleIdentifier ?? release) + "/config.yen").utf8))
        }
    }

    func read() -> ConfigurationTraversal {
        switch selection {
        case .file(let path):
            return .load(rootBytes: path, homeBytes: home)
        case .defaults(let xdg, let support):
            let plain = Array((support + "/config").utf8)
            let current = Array((support + "/config.yen").utf8)
            var paths = [Array((xdg + "/config").utf8), Array((xdg + "/config.yen").utf8), plain]
            // Only Application Support prefers the nonempty plain file when config.yen is unavailable.
            if ConfigurationInput.isNonemptyRegularFile(current) || !ConfigurationInput.isNonemptyRegularFile(plain) {
                paths.append(current)
            }
            return ConfigurationTraversal(paths: paths, optional: true, home: home, allowOpaque: true,
                                          resolve: ConfigurationInput.resolve, open: ConfigurationInput.open)
        }
    }

    private static func directory(_ path: String) -> String {
        path.isEmpty || path.hasSuffix("/") ? path : path + "/"
    }
}
