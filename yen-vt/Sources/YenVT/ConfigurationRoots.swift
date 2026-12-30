import Foundation

/// The macOS host selects a file or the default directories once. Full reloads reopen the files.
struct ConfigurationRoots: Sendable {
    private enum Selection: Sendable {
        case file([UInt8])
        case defaults(xdg: String, support: String)
    }

    static let release = "com.yenchat.yen"

    private let selection: Selection
    private let home: [UInt8]
    private let folder: String
    let themes: ConfigurationTheme.Paths

    /// `resourcesDirectory` holds the bundled `themes` folder.
    /// `readsDefaults` reads the files of every bundle where the release has its own, as the engine's actions do.
    init(environment: [String: String], homeDirectory: String,
         applicationSupportDirectory: String, bundleIdentifier: String?, resourcesDirectory: String? = nil,
         currentDirectory: String = FileManager.default.currentDirectoryPath, readsDefaults: Bool = false) {
        func absolute(_ path: String) -> String {
            path.hasPrefix("/") ? path : Self.directory(currentDirectory) + path
        }
        let engineHome = environment["HOME"] ?? homeDirectory
        home = Array(engineHome.utf8)
        folder = currentDirectory

        let xdg = environment["XDG_CONFIG_HOME"] ?? ""
        let base = absolute(xdg.isEmpty ? Self.directory(engineHome) + ".config" : xdg)
        let settings = Self.directory(base) + "yen"
        let named = environment["YEN_RESOURCES_DIR"] ?? ""
        themes = .init(user: settings + "/themes", bundled: (named.isEmpty ? resourcesDirectory : named).map {
            Self.directory(absolute($0)) + "themes"
        }, home: engineHome)

        if let path = environment["YEN_CONFIG_PATH"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !path.isEmpty {
            selection = .file(Array(absolute(path).utf8))
        } else if readsDefaults || bundleIdentifier == Self.release {
            selection = .defaults(xdg: settings, support: Self.directory(applicationSupportDirectory)
                + (bundleIdentifier ?? Self.release))
        } else {
            // Other bundles pass the Settings file explicitly, bypassing engine discovery.
            let support = Self.directory(homeDirectory) + "Library/Application Support/"
            selection = .file(Array((support + (bundleIdentifier ?? Self.release) + "/config.yen").utf8))
        }
    }

    /// `arguments` are the words of the command line after the name of the program.
    func read(arguments words: [[UInt8]] = []) -> ConfigurationTraversal {
        let arguments = ConfigurationArguments(words)
        let paths = rootPaths()
        let load = ConfigurationTraversal(
            paths: arguments.readsRootFiles ? paths : [], optional: isDefault, home: home,
            arguments: (arguments, Array(folder.utf8)),
            resolve: ConfigurationInput.resolve, open: ConfigurationInput.open
        )
        if isDefault, let last = paths.last, paths.allSatisfy(ConfigurationInput.isMissing) {
            Self.writeTemplate(to: String(decoding: last, as: UTF8.self))
        }
        return load
    }

    private var isDefault: Bool { if case .defaults = selection { true } else { false } }

    private func rootPaths() -> [[UInt8]] {
        switch selection {
        case .file(let path): return [path]
        case .defaults(let xdg, let support):
            let plain = Array((support + "/config").utf8)
            let current = Array((support + "/config.yen").utf8)
            var paths = [Array((xdg + "/config").utf8), Array((xdg + "/config.yen").utf8), plain]
            // Only Application Support prefers the nonempty plain file when config.yen is unavailable.
            if ConfigurationInput.isNonemptyRegularFile(current) || !ConfigurationInput.isNonemptyRegularFile(plain) {
                paths.append(current)
            }
            return paths
        }
    }

    /// The file that Open Config opens (src/config/edit.zig openPath). The first one is made when there is none.
    /// Empty when a file cannot be read and none before it has text, because the user's own file can be that one.
    func fileToOpen() -> String {
        switch selection {
        case .file(let path): return String(decoding: path, as: UTF8.self)
        case .defaults(let xdg, let support):
            let files = [support, xdg].flatMap { [$0 + "/config.yen", $0 + "/config"] }
            var empty: String?
            for file in files {
                switch ConfigurationInput.size(Array(file.utf8)) {
                case .success(0): empty = empty ?? file
                case .success: return file
                case .failure(.missing): continue
                case .failure: return ""
                }
            }
            if let empty { return empty }
            Self.write("", to: files[0])
            return files[0]
        }
    }

    static func writeTemplate(to path: String) { write(ConfigurationTemplate.text(path: path), to: path) }

    private static func write(_ text: String, to path: String) {
        let file = URL(filePath: path, directoryHint: .notDirectory)
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: file, options: .withoutOverwriting)
        } catch {
            NSLog("The first config file was not written: %@", "\(error)")
        }
    }

    private static func directory(_ path: String) -> String {
        path.isEmpty || path.hasSuffix("/") ? path : path + "/"
    }
}
