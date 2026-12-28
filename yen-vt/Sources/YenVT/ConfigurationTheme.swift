struct ConfigurationTheme: Sendable {
    enum Appearance { case light, dark }

    struct Paths {
        let user: String
        let bundled: String?
        let home: String?
    }

    struct Reference: Equatable, Sendable {
        let light: [UInt8]
        let dark: [UInt8]
        let origin: ConfigurationFile.Origin
    }

    struct Diagnostic: Equatable, Sendable {
        enum Issue: Equatable, Sendable {
            case valueRequired, invalidValue, named(String), invalidPath
            case open([UInt8], ConfigurationTraversal.Failure)
            case readFailure, lineTooLong, tooLarge
        }

        let origin: ConfigurationFile.Origin
        let issue: Issue
        /// The value or the theme name that the message shows.
        var subject: [UInt8] = []
    }

    struct Resolution {
        let reference: Reference?
        let path: [UInt8]?
        let file: ConfigurationFile
        /// The UTF-8 view omits byte-only directives. Materialize settings from file.
        var entries: [ConfigurationFile.Entry] { file.entries }
        let traversalDiagnostics: [ConfigurationTraversal.Diagnostic]
        let diagnostics: [Diagnostic]

        func values(for host: ConfigurationValues.Host) -> ConfigurationValues.Resolution {
            // Config.zig finalize compares the names after it expands `~/`.
            func name(_ bytes: [UInt8]) -> [UInt8] {
                bytes.starts(with: "~/".utf8) ? host.home + bytes.dropFirst() : bytes
            }
            let differ = reference.map { name($0.light) != name($0.dark) } ?? false
            return ConfigurationValues.resolve(file, themesDiffer: differ, host: host)
        }

        /// The errors the engine shows. It writes the other failures to its log.
        var errors: [String] {
            diagnostics.filter(\.isError).map { "\($0)" } + traversalDiagnostics.filter(\.isError).map { "\($0)" }
        }
    }

    typealias Open = ([UInt8]) -> Result<ConfigurationTraversal.Reader, ConfigurationTraversal.Failure>

    private var reference: Reference?
    private var diagnostics: [Diagnostic] = []

    mutating func observe(_ token: ConfigurationScanner.Token) {
        let origin: ConfigurationFile.Origin
        let value: [UInt8]?
        switch token {
        case .entry(let entry) where entry.key == "theme":
            origin = entry.origin
            value = entry.value.map { Array($0.utf8) }
        case .malformed(let source, let key, let bytes) where key.elementsEqual("theme".utf8):
            origin = source
            value = bytes
        default: return
        }
        guard let value else {
            diagnostics.append(.init(origin: origin, issue: .valueRequired))
            return
        }
        if value.isEmpty {
            reference = nil
        } else {
            do {
                reference = try Reference(value, origin: origin)
            } catch {
                let issue: Diagnostic.Issue = if case .named(let name) = error { .named(name) } else { .invalidValue }
                diagnostics.append(.init(origin: origin, issue: issue, subject: value))
            }
        }
    }

    fileprivate func resolve(
        _ appearance: Appearance, paths: Paths, traversal: ConfigurationTraversal, open: Open
    ) -> Resolution {
        var bareIncludes: [ConfigurationTraversal.Diagnostic] = []
        func result(_ file: ConfigurationFile, path: [UInt8]? = nil, issues: [Diagnostic] = []) -> Resolution {
            .init(reference: reference, path: path, file: file,
                  traversalDiagnostics: bareIncludes + traversal.diagnostics, diagnostics: diagnostics + issues)
        }
        guard let reference else { return result(traversal.file) }
        let name = appearance == .light ? reference.light : reference.dark
        func failure(_ issues: [Diagnostic.Issue]) -> Resolution {
            let errors = issues.map { Diagnostic(origin: reference.origin, issue: $0, subject: name) }
            return result(traversal.file, issues: errors)
        }
        guard let candidates = paths.candidates(for: name) else { return failure([.invalidPath]) }
        for path in candidates {
            guard ConfigurationTraversal.absolute(path) else { return failure([.invalidPath]) }
            switch open(path) {
            case .failure(.missing): continue
            case .failure(let error): return failure([.open(path, error)])
            case .success(let read):
                var file = ConfigurationFile()
                let budget = ConfigurationTraversal.Budget()
                // The engine checks these two keys in a theme file and then ignores them.
                var nested = ConfigurationTheme()
                // loadTheme uses LineIterator directly, without the root BOM probe or include queue.
                let label = ConfigurationTraversal.label(path)
                let status = file.append(source: label, kind: .theme, read: budget.limiting(read)) { token in
                    nested.observe(token)
                    if case .entry(let entry) = token, entry.key == "config-file", entry.value == nil {
                        bareIncludes.append(.init(origin: entry.origin, issue: .valueRequired))
                    }
                }
                var issues = nested.diagnostics
                switch status {
                case .endOfFile: break
                case .readFailure(let origin):
                    issues.append(.init(origin: origin, issue: budget.isSpent ? .tooLarge : .readFailure))
                case .lineTooLong(let origin): issues.append(.init(origin: origin, issue: .lineTooLong))
                }
                file.replay(traversal.file)
                return result(file, path: path, issues: issues)
            }
        }
        return failure(candidates.map { .open($0, .missing) })
    }
}

private extension ConfigurationTheme.Paths {
    func candidates(for name: [UInt8]) -> [[UInt8]]? {
        let slash = UInt8(ascii: "/")
        if name.first == slash { return [name] }
        if name.starts(with: "~/".utf8) {
            guard let home, !home.isEmpty,
                  name.count - 1 <= ConfigurationTraversal.homeExpansionCapacity - home.utf8.count else { return nil }
            return [Array(home.utf8) + name.dropFirst()]
        }
        guard !name.contains(slash) else { return nil }
        return [user, bundled].compactMap { $0 }.map { directory in
            let prefix = Array(directory.utf8)
            guard !prefix.isEmpty else { return [] }
            return prefix + (prefix.last == slash || name.isEmpty ? [] : [slash]) + name
        }
    }
}

private extension ConfigurationTheme.Reference {
    init(_ value: [UInt8], origin: ConfigurationFile.Origin) throws(ConfigurationIssue) {
        guard value.contains(where: { ",:=".utf8.contains($0) }) else {
            let name = Array(ConfigurationScanner.trim(value[...]))
            self.init(light: name, dark: name, origin: origin)
            return
        }
        var light: [UInt8]?
        var dark: [UInt8]?
        try ConfigurationRecord.read(value) { key, name throws(ConfigurationIssue) in
            switch key {
            case "light": light = name
            case "dark": dark = name
            default: throw .invalidValue
            }
        }
        guard let light, let dark else { throw .invalidValue }
        self.init(light: light, dark: dark, origin: origin)
    }
}

extension ConfigurationTraversal {
    func resolvingTheme(
        _ appearance: ConfigurationTheme.Appearance, paths: ConfigurationTheme.Paths,
        open: ConfigurationTheme.Open = ConfigurationInput.open
    ) -> ConfigurationTheme.Resolution {
        theme.resolve(appearance, paths: paths, traversal: self, open: open)
    }
}
