import AppKit

extension ConfigurationValues {
    /// One event of the reader, in the order the engine applies it.
    enum Step {
        case tokens(ArraySlice<ConfigurationScanner.Token>)
        /// The engine resolves relative paths now, from the folder of the file that ended.
        case end(folder: [UInt8])
        /// The words after `-e` and what they imply.
        case command([[UInt8]])
    }

    /// The theme ends without resolving a path. An empty root file is refused, and an empty include adds no path.
    static func steps(_ file: ConfigurationFile) -> [Step] {
        let tokens = file.tokens
        var start = 0
        return file.loadedFiles.flatMap { input -> [Step] in
            defer { start = input.tokenEnd }
            let read = Step.tokens(tokens[start..<input.tokenEnd])
            return [read] + (input.command.map { [.command($0)] } ?? []) + (input.folder.map { [.end(folder: $0)] } ?? [])
        }
    }

    /// The facts outside the files that decide a default.
    public struct Host: Sendable {
        public var home: [UInt8]
        /// The login shell and home folder of the account, when the account names them.
        public var accountShell: [UInt8]?
        public var accountHome: [UInt8]?
        /// `SHELL`, which counts only when a command line started the app.
        public var shell: [UInt8]?
        public var startedFromCommandLine: Bool
        public var clickInterval: UInt32
        public var channel: ReleaseChannel
    }

    /// The final values, in the engine's order: file steps, then the theme pair, defaults and limits.
    struct Resolution {
        let values: ConfigurationValues
        let diagnostics: [Diagnostic]
        /// The last assignment that applied, including a reset.
        let origins: [Key: ConfigurationFile.Origin]
    }

    static func resolve(
        _ file: ConfigurationFile, themesDiffer: Bool, host: Host,
        open: @escaping ConfigurationTraversal.ByteResolver = ConfigurationInput.resolve
    ) -> Resolution {
        var reader = Reader(values: .initial)
        for step in steps(file) {
            switch step {
            case .tokens(let tokens): tokens.forEach { reader.apply($0) }
            case .end(let folder):
                reader.resolvePaths(from: .init(folder: folder, home: host.home, open: open))
            case .command(let words): reader.values.run(words)
            }
        }
        reader.values.finalize(themesDiffer: themesDiffer, host: host)
        return .init(values: reader.values, diagnostics: reader.diagnostics, origins: reader.origins)
    }

    // The engine starts from these three values, but an empty assignment restores the field's own default.
    private static let initial: Self = {
        var values = Self()
        values.macosTitlebarStyle = .tabs
        values.commandPaletteEntry = .bundled
        values.link.matchesURLs = true
        return values
    }()
}

private struct Reader {
    typealias Values = ConfigurationValues

    var values: Values
    var diagnostics: [Values.Diagnostic] = []
    var origins: [Values.Key: ConfigurationFile.Origin] = [:]

    mutating func apply(_ token: ConfigurationScanner.Token) {
        switch token {
        case .entry(let entry):
            apply(Array(entry.key.utf8), entry.value.map { Array($0.utf8) }, at: entry.origin)
        case .malformed(let origin, let key, let value):
            apply(key, value, at: origin)
        }
    }

    private mutating func apply(_ name: [UInt8], _ token: [UInt8]?, at origin: ConfigurationFile.Origin) {
        let issue: ConfigurationIssue
        if let key = Values.Key(bytes: name) {
            do {
                if try values.assign(token, to: key) { origins[key] = origin }
                return
            } catch { issue = error }
        } else {
            issue = .unknownField
        }
        // The include queue already reports this one.
        if issue == .valueRequired && name.elementsEqual("config-file".utf8) { return }
        if values.applyFormerSpelling(String(decoding: name, as: UTF8.self), token) { return }
        diagnostics.append(.init(origin: origin, key: name, value: token, issue: issue))
    }

    mutating func resolvePaths(from base: Values.PathBase) {
        for (key, issue) in values.resolvePaths(from: base) {
            diagnostics.append(.init(origin: origins[key], key: Array(key.rawValue.utf8), value: nil, issue: issue))
        }
    }
}

extension ConfigurationValues {
    /// Names and values of earlier releases. True means that nothing is left to report.
    fileprivate mutating func applyFormerSpelling(_ name: String, _ token: [UInt8]?) -> Bool {
        let value = token.map { String(decoding: $0, as: UTF8.self) }
        switch (name, value) {
        case ("background-blur-radius", _): return renamed(token, to: .backgroundBlur)
        case ("adw-toolbar-style", _): return renamed(token, to: .gtkToolbarStyle)
        case ("scrollback-limit", _): return renamed(token, to: .scrollbackLimitBytes)
        case ("gtk-tabs-location", "hidden"): windowShowTabBar = .never
        case ("gtk-single-instance", "desktop"): gtkSingleInstance = .detect
        case ("macos-dock-drop-behavior", "window"): macosDockDropBehavior = .newWindow
        case ("copy-on-select", "true"): copyOnSelect = .both
        case ("copy-on-select", "false"): copyOnSelect = .none
        case ("bold-is-bright", _):
            guard let bright = try? Bool(token) else { return false }
            if bright { boldColor = .bright }
        // ConfigurationColors applies and reports these two.
        case ("cursor-invert-fg-bg", _), ("selection-invert-fg-bg", _): break
        default: return false
        }
        return true
    }

    private mutating func renamed(_ token: [UInt8]?, to key: Key) -> Bool {
        (try? assign(token, to: key)) ?? false
    }

    /// `-e` runs one command and then lets the app quit, whatever the files say.
    fileprivate mutating func run(_ command: [[UInt8]]) {
        initialCommand = .direct(command.map { Text($0) })
        gtkSingleInstance = .false
        quitAfterLastWindowClosed = true
        quitAfterLastWindowClosedDelay = nil
        if shellIntegration != .none { shellIntegration = .detect }
    }

    fileprivate mutating func finalize(themesDiffer: Bool, host: Host) {
        // A fixed window theme would hide the second half of a light and dark pair.
        if themesDiffer && windowTheme == .auto { windowTheme = .system }
        if term.bytes.isEmpty { term = Self.defaults.term }
        resolveLaunch(host)
        if clickRepeatInterval == 0 { clickRepeatInterval = host.clickInterval }

        mouseScrollMultiplier.precision = Self.clamp(mouseScrollMultiplier.precision, 0.01, 10_000)
        mouseScrollMultiplier.discrete = Self.clamp(mouseScrollMultiplier.discrete, 0.01, 10_000)
        unfocusedSplitOpacity = Self.clamp(unfocusedSplitOpacity, 0.15, 1)
        minimumContrast = Self.clamp(minimumContrast, 1, 21)
        faintOpacity = Double.maximum(0, Double.minimum(faintOpacity, 1))
        if windowWidth > 0 { windowWidth = max(10, windowWidth) }
        if windowHeight > 0 { windowHeight = max(4, windowHeight) }

        if !linkUrl { link.matchesURLs = false }
        autoUpdateChannel = autoUpdateChannel ?? host.channel
    }

    private mutating func resolveLaunch(_ host: Host) {
        if command == nil {
            let shell = (host.startedFromCommandLine ? host.shell : nil) ?? host.accountShell
            command = shell.map { .shell(Text($0)) }
        }
        switch workingDirectory ?? (host.startedFromCommandLine ? .inherit : .home) {
        case .inherit: workingDirectory = .inherit
        case .home: workingDirectory = host.accountHome.map { .path(Text($0)) } ?? .inherit
        case .path(let path):
            let fits = host.home.count + path.bytes.count - 1 <= ConfigurationTraversal.homeExpansionCapacity
            guard path.bytes.starts(with: "~/".utf8), fits else {
                workingDirectory = .path(path)
                return
            }
            workingDirectory = .path(Text(host.home + path.bytes.dropFirst()))
        }
    }

    // NaN becomes the lower limit here and the upper one for faint-opacity, as in the engine.
    private static func clamp(_ value: Double, _ low: Double, _ high: Double) -> Double {
        Double.minimum(high, Double.maximum(low, value))
    }
}

extension ConfigurationValues.Host {
    @MainActor public static func current(
        environment: [String: String] = ProcessInfo.processInfo.environment, channel: ConfigurationValues.ReleaseChannel
    ) -> Self {
        let account = getpwuid(getuid())
        func field(_ text: UnsafeMutablePointer<CChar>?) -> [UInt8]? {
            text.map { Array(String(cString: $0).utf8) }
        }
        let fromApp = environment["YEN_MAC_LAUNCH_SOURCE"] == "app" || getppid() == 1
        let fromTerminal = environment["TERM_PROGRAM"]?.isEmpty == false || CommandLine.arguments.count > 1
        return Self(
            home: Array((environment["HOME"] ?? FileManager.default.homeDirectoryForCurrentUser.path).utf8),
            accountShell: field(account?.pointee.pw_shell), accountHome: field(account?.pointee.pw_dir),
            shell: environment["SHELL"].map { Array($0.utf8) }, startedFromCommandLine: !fromApp && fromTerminal,
            clickInterval: UInt32((NSEvent.doubleClickInterval * 1000).rounded(.up)), channel: channel
        )
    }
}
