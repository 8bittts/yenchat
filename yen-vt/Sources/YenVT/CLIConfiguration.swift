import Foundation
import GhosttyVt

/// The user's configuration as an action reads it. In the texts here each character is one byte, as in `Shown`.
struct CLIConfiguration {
    let files: ConfigurationTraversal
    let theme: ConfigurationTheme.Resolution
    let resolution: ConfigurationValues.Resolution
    /// The engine resolves the theme of the default files two times and reports it two times.
    let isDefault: Bool

    /// Reads the default files and then the settings among `arguments`. The engine writes a first file when there is none.
    init(_ system: CLISystem, arguments: [String] = []) {
        let paths = Paths(system)
        if !paths.all.contains(where: FileManager.default.fileExists) { paths.writeTemplate() }
        let files = paths.roots.read(arguments: arguments.map { Array($0.utf8) })
        self.init(files, paths.roots.themes, host: system.host, isDefault: true)
    }

    init(_ files: ConfigurationTraversal, _ system: CLISystem, isDefault: Bool) {
        self.init(files, Paths(system).roots.themes, host: system.host, isDefault: isDefault)
    }

    private init(_ files: ConfigurationTraversal, _ paths: ConfigurationTheme.Paths,
                 host: ConfigurationValues.Host, isDefault: Bool) {
        self.files = files
        self.isDefault = isDefault
        theme = files.resolvingTheme(.light, paths: paths)
        resolution = theme.values(for: host)
    }

    /// What the app loaded. Its engine resolves the theme once.
    init(_ files: ConfigurationTraversal, _ theme: ConfigurationTheme.Resolution, _ resolution: ConfigurationValues.Resolution) {
        self.files = files
        self.theme = theme
        self.resolution = resolution
        isDefault = false
    }

    /// Reads 1 file with the default values around it. No include and no theme of the file opens.
    init(alone file: ConfigurationFile, path: String, _ system: CLISystem) {
        files = ConfigurationTraversal(paths: [], home: nil, resolve: { _, _ in .failure(.missing) },
                                       open: { _ in .failure(.missing) })
        isDefault = false
        theme = .init(reference: nil, path: Array(path.utf8), file: file, traversalDiagnostics: [], diagnostics: [])
        resolution = ConfigurationValues.resolve(file, themesDiffer: false, host: system.host)
    }

    struct Paths {
        let roots: ConfigurationRoots
        private let user: String
        private let support: String

        init(_ system: CLISystem) {
            var environment = system.environment
            environment["YEN_CONFIG_PATH"] = nil
            roots = ConfigurationRoots(
                environment: environment, homeDirectory: system.home,
                applicationSupportDirectory: system.support, bundleIdentifier: system.folder,
                resourcesDirectory: system.resources, currentDirectory: system.directory, readsDefaults: true
            )
            user = (system.variable("XDG_CONFIG_HOME") ?? system.home + "/.config") + "/yen"
            support = system.support + "/" + system.folder
        }

        var themes: String { roots.themes.user }
        var all: [String] { [support, user].flatMap { [$0 + "/config.yen", $0 + "/config"] } }
        /// The file to edit: the first one with text.
        var preferred: String {
            all.first { ConfigurationInput.isNonemptyRegularFile(Array($0.utf8)) } ?? all[0]
        }

        func writeTemplate() {
            ConfigurationRoots.writeTemplate(to: all[0])
        }
    }
}

extension CLISystem {
    var home: String { environment["HOME"] ?? String(decoding: host.home, as: UTF8.self) }
    var state: String { variable("XDG_STATE_HOME") ?? home + "/.local/state" }

    /// The app's folder in `support`. The engine and the shell's `yen` use the name of the release for any other text.
    var folder: String {
        guard let bundle, bundle != ".", bundle != "..", bundle.wholeMatch(of: /[A-Za-z0-9.-]+/) != nil else {
            return ConfigurationRoots.release
        }
        return bundle
    }
}

// MARK: Errors

extension CLIConfiguration {
    /// Every error in the engine's words and order, and then a file above the limit that only YEN has.
    var errors: [String] {
        engineErrors + (files.diagnostics.filter { $0.issue == .tooLarge }.map(\.description)
            + theme.diagnostics.filter { $0.issue == .tooLarge }.map(\.description)).map { Shown.latin($0.utf8) }
    }

    private var engineErrors: [String] {
        guard theme.path != nil else {
            let failure = theme.diagnostics.flatMap(themeErrors)
            return fileErrors(from: 0, located: true, includes: true) + failure + (isDefault ? failure : [])
        }
        // The engine reads the theme first and then the user's lines again, without their places.
        return fileErrors(from: 0, to: 1, located: true, includes: false)
            + fileErrors(from: isDefault ? 0 : 1, located: false, includes: !isDefault)
    }

    private func fileErrors(from first: Int, to last: Int? = nil, located: Bool, includes: Bool) -> [String] {
        let inputs = theme.file.loadedFiles
        let tokens = theme.file.tokens
        let texts = tokenErrors
        let themes = theme.path == nil ? 0 : 1
        func included(before file: Int) -> [String] {
            zip(files.diagnostics, files.diagnosticPlaces).filter { includes && $1 == file }.compactMap { includeError($0.0) }
        }
        var result: [String] = []
        for file in first..<(last ?? inputs.count) {
            result += included(before: file - themes)
            let start = file == 0 ? 0 : inputs[file - 1].tokenEnd
            var lines = tokens[start..<inputs[file].tokenEnd].map(\.origin).compactMap { origin in
                texts[origin.place].map { (origin: origin, text: $0) }
            }
            let words = wordErrors.filter { $0.file == file - themes && (located || !$0.isCommand) }.map { ($0.origin, $0.text) }
            if !words.isEmpty { lines = (lines + words).sorted { $0.origin.line < $1.origin.line } }
            result += lines.map { (located ? Shown.latin($0.origin.place.utf8) + ":" : "") + $0.text }
        }
        result += included(before: inputs.count - themes)
        // The engine keeps -e after every line that it reads again.
        return result + (located ? [] : wordErrors.filter(\.isCommand).map { String($0.text.dropFirst()) })
    }

    /// The words of the command line that are no settings, and the file that the command line counts as.
    private var wordErrors: [(file: Int, origin: ConfigurationFile.Origin, isCommand: Bool, text: String)] {
        zip(files.diagnostics, files.diagnosticPlaces).compactMap { error, end in
            switch error.issue {
            case .invalidArgument(let word): (end - 1, error.origin, false, Shown.latin(word) + ": invalid field")
            case .missingCommand: (end - 1, error.origin, true, " missing command after -e")
            default: nil
            }
        }
    }

    /// The errors of single lines, by place.
    private var tokenErrors: [String: String] {
        var written: [String: (key: String, value: String)] = [:]
        for token in theme.file.tokens { written[token.origin.place] = token.shown }
        // An include or a theme that does not open is no error of its line.
        let elsewhere = files.diagnostics.filter { $0.issue != .valueRequired }.map(\.origin.place)
            + theme.diagnostics.filter {
                if case .named = $0.issue { return false }
                return ![.valueRequired, .invalidValue].contains($0.issue)
            }.map(\.origin.place)
        var result: [String: String] = [:]
        for error in Owned(theme, bindings: ConfigurationBindings(theme.file), palette: []).errors {
            let place = "\(error.source):\(error.line)"
            guard !elsewhere.contains(place), let (key, value) = written[place] else { continue }
            result[place] = "\(key): \(Owned.message(error.text, key: key, value: value))"
        }
        for error in Shown.placed(theme) { result["\(error.source):\(error.line)"] = error.text }
        for error in resolution.diagnostics {
            guard let origin = error.origin else { continue }
            result[origin.place] = Shown.located(error).text
        }
        return result
    }

    private func includeError(_ error: ConfigurationTraversal.Diagnostic) -> String? {
        switch error.issue {
        case .cycle(let path): "config-file \(Shown.latin(path.utf8)): cycle detected"
        case .open(let path, .notFile):
            "config-file \(Shown.latin(path.utf8)): not reading because file type is \(Self.kind(Array(path.utf8)))"
        case .open(let path, let failure):
            "error opening config-file \(Shown.latin(path.utf8)): error.\(failure.engineName)"
        case .resolve(let path, let failure):
            "error resolving file path \(Shown.latin(path.utf8)): error.\(failure.engineName)"
        case .invalidArgument, .missingCommand, .valueRequired, .readFailure, .unsupportedPathBytes, .invalidURL,
             .homeUnavailable, .homePathTooLong, .tooLarge: nil
        }
    }

    private func themeErrors(_ error: ConfigurationTheme.Diagnostic) -> [String] {
        let name = Shown.latin(error.subject)
        let isPath = name.hasPrefix("/") || name.hasPrefix("~/")
        switch error.issue {
        case .invalidPath:
            return ["theme \"\(name)\" cannot include path separators unless it is an absolute path"]
        case .open(let path, .missing):
            let path = Shown.latin(path)
            return [isPath ? "failed to load theme from the path \"\(path)\""
                        : "theme \"\(name)\" not found, tried path \"\(path)\""]
        case .open(let path, .notFile):
            return ["not reading theme from \"\(isPath ? Shown.latin(path) : name)\": it is a \(Self.kind(path))"]
        case .open(let path, let failure):
            let path = Shown.latin(path)
            return [(isPath ? "failed to load theme from the path \"\(path)\""
                        : "failed to load theme \"\(name)\" from the file \"\(path)\"") + ": error.\(failure.engineName)"]
        case .valueRequired, .invalidValue, .named, .readFailure, .lineTooLong, .tooLarge: return []
        }
    }

    private static func kind(_ path: [UInt8]) -> String {
        var info = stat()
        guard stat(String(decoding: path, as: UTF8.self), &info) == 0 else { return "unknown" }
        return switch info.st_mode & S_IFMT {
        case S_IFDIR: "directory"
        case S_IFCHR: "character_device"
        case S_IFBLK: "block_device"
        case S_IFIFO: "named_pipe"
        case S_IFSOCK: "unix_domain_socket"
        default: "unknown"
        }
    }
}

extension ConfigurationTraversal.Failure {
    var engineName: String {
        switch self {
        case .missing, .missingDirectory: "FileNotFound"
        case .denied, .inaccessibleDirectory: "AccessDenied"
        case .notFile, .other: "Unexpected"
        }
    }
}

private extension ConfigurationFile.Origin {
    var place: String { "\(source):\(line)" }
}

extension ConfigurationScanner.Token {
    var origin: ConfigurationFile.Origin {
        switch self {
        case .entry(let entry): entry.origin
        case .malformed(let origin, _, _): origin
        }
    }

    var shown: (key: String, value: String) {
        switch self {
        case .entry(let entry): (Shown.latin(entry.key.utf8), Shown.latin((entry.value ?? "").utf8))
        case .malformed(_, let key, let value): (Shown.latin(key), Shown.latin(value ?? []))
        }
    }
}

// MARK: Values

extension RGBColor {
    /// The library's 256 colors.
    static let defaultPalette: [RGBColor] = {
        var colors = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
        ghostty_color_palette_default(&colors)
        return colors.map { RGBColor(red: $0.r, green: $0.g, blue: $0.b) }
    }()
}

/// The lines that the engine prints for each setting.
struct CLISettings: Sendable {
    private var values: [String: [String]]
    private let bindings: CLIBindings
    private let matchesURLs: Bool

    /// The defaults before the engine derives any value from the computer.
    static let defaults = Self(
        ConfigurationTraversal(paths: [], home: nil, resolve: { _, _ in .failure(.missing) },
                               open: { _ in .failure(.missing) })
            .resolvingTheme(.light, paths: .init(user: "", bundled: nil, home: nil)),
        .initial
    )

    init(_ configuration: CLIConfiguration) {
        self.init(configuration.theme, configuration.resolution.values)
        for face in ["-bold", "-italic", "-bold-italic"] where values["font-family" + face] == [""] {
            values["font-family" + face] = values["font-family"]
        }
    }

    private init(_ theme: ConfigurationTheme.Resolution, _ resolved: ConfigurationValues) {
        let palette = RGBColor.defaultPalette.enumerated().map { "\($0)=" + Shown.color($1) }
        let read = ConfigurationBindings(theme.file)
        bindings = CLIBindings(read)
        matchesURLs = resolved.link.matchesURLs
        values = Owned(theme, bindings: read, palette: palette).values
        values.merge(Shown.lines(of: resolved)) { $1 }
        values["key-remap"] = read.remaps.lines.isEmpty ? [""] : read.remaps.lines
        values["keybind"] = bindings.lines
        values["font-feature"] = Self.features(theme.file)
    }

    /// The engine keeps the lines as written. An empty one removes those before it.
    private static func features(_ file: ConfigurationFile) -> [String] {
        let lines = file.tokens.map(\.shown).filter { $0.key == "font-feature" }.map(\.value)
        let kept = lines.lastIndex(of: "").map { Array(lines[($0 + 1)...]) } ?? lines
        return kept.isEmpty ? [""] : kept
    }

    func text(changedOnly: Bool, docs: Bool) -> String {
        var result = ""
        for name in CLIHelp.options.names where !changedOnly || differs(name) {
            let help = docs ? CLIHelp.options.text(name) : nil
            if let help { result += lines(help).map { "# \($0)\n" }.joined() }
            result += (values[name] ?? []).map { "\(name) = \($0)\n" }.joined()
            if help != nil { result += "\n" }
        }
        return result
    }

    private func differs(_ name: String) -> Bool {
        // A link has no text of its own.
        name == "link" ? !matchesURLs
            : name == "keybind" ? bindings.identity != Self.defaults.bindings.identity
            : values[name] != Self.defaults.values[name]
    }

    private func lines(_ help: String) -> [Substring] {
        Shown.latin(help.utf8).split(separator: "\n", omittingEmptySubsequences: false)
    }
}
