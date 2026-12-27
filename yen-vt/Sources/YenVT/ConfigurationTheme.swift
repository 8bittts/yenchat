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
            case valueRequired, invalidValue, invalidPath
            case open([UInt8], ConfigurationTraversal.Failure)
            case readFailure, lineTooLong
        }

        let origin: ConfigurationFile.Origin
        let issue: Issue
    }

    struct Resolution {
        let reference: Reference?
        let path: [UInt8]?
        let file: ConfigurationFile
        /// The UTF-8 view omits byte-only directives. Materialize settings from file.
        var entries: [ConfigurationFile.Entry] { file.entries }
        let traversalDiagnostics: [ConfigurationTraversal.Diagnostic]
        let diagnostics: [Diagnostic]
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
        } else if let parsed = Reference(value, origin: origin) {
            reference = parsed
        } else {
            diagnostics.append(.init(origin: origin, issue: .invalidValue))
        }
    }

    fileprivate func resolve(
        _ appearance: Appearance, paths: Paths, traversal: ConfigurationTraversal, open: Open
    ) -> Resolution {
        func result(_ file: ConfigurationFile, path: [UInt8]? = nil, issues: [Diagnostic] = []) -> Resolution {
            .init(reference: reference, path: path, file: file,
                  traversalDiagnostics: traversal.diagnostics, diagnostics: diagnostics + issues)
        }
        guard let reference else { return result(traversal.file) }
        let name = appearance == .light ? reference.light : reference.dark
        func failure(_ issues: [Diagnostic.Issue]) -> Resolution {
            let errors = issues.map { Diagnostic(origin: reference.origin, issue: $0) }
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
                var issues: [Diagnostic] = []
                // loadTheme uses LineIterator directly, without the root BOM probe or include queue.
                let status = file.append(source: ConfigurationTraversal.label(path), kind: .theme, read: read)
                switch status {
                case .endOfFile: break
                case .readFailure(let origin): issues.append(.init(origin: origin, issue: .readFailure))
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
    init?(_ value: [UInt8], origin: ConfigurationFile.Origin) {
        guard value.contains(where: { $0 == 0x2c || $0 == 0x3a || $0 == 0x3d }) else {
            let name = Array(ConfigurationScanner.trim(value[...]))
            self.init(light: name, dark: name, origin: origin)
            return
        }
        var light: [UInt8]?
        var dark: [UInt8]?
        var tail = value[...]
        while !tail.isEmpty {
            let start = tail.startIndex
            var quoted = false
            while let byte = tail.first {
                if byte == 0x2c && !quoted { break }
                tail.removeFirst()
                if byte == 0x22 { quoted.toggle() }
                if byte == 0x5c && Self.escape(&tail, decoding: false) == nil { return nil }
            }
            guard !quoted else { return nil }
            let field = value[start..<tail.startIndex]
            guard let colon = field.firstIndex(of: 0x3a),
                  let name = Self.name(ConfigurationScanner.trim(field[(colon + 1)...])) else { return nil }
            let key = ConfigurationScanner.trim(field[..<colon])
            if key.elementsEqual("light".utf8) { light = name }
            else if key.elementsEqual("dark".utf8) { dark = name }
            else { return nil }
            tail = tail.dropFirst()
        }
        guard let light, let dark else { return nil }
        self.init(light: light, dark: dark, origin: origin)
    }

    // CommaSplitter validates escapes everywhere. parseAutoStruct decodes only fully quoted values.
    static func name(_ value: ArraySlice<UInt8>) -> [UInt8]? {
        guard value.count >= 2, value.first == 0x22, value.last == 0x22 else { return Array(value) }
        var tail = value.dropFirst().dropLast()
        var result: [UInt8] = []
        while let byte = tail.popFirst() {
            if byte == 0x5c {
                guard let bytes = escape(&tail, decoding: true) else { return nil }
                result += bytes
            } else {
                guard byte != 0x22 else { return nil }
                result.append(byte)
            }
        }
        return result
    }
}

extension ConfigurationTheme.Reference {
    /// One Zig string escape, after its backslash.
    static func escape(_ tail: inout ArraySlice<UInt8>, decoding: Bool) -> [UInt8]? {
        guard let byte = tail.popFirst() else { return nil }
        switch byte {
        case 0x22, 0x27, 0x5c: return [byte]
        case 0x6e: return [10]
        case 0x72: return [13]
        case 0x74: return [9]
        case 0x78:
            guard tail.count >= 2, let hex = hex(tail.prefix(2)) else { return nil }
            tail = tail.dropFirst(2)
            return [UInt8(hex)]
        case 0x75:
            guard tail.popFirst() == 0x7b, let end = tail.firstIndex(of: 0x7d),
                  let code = hex(tail[..<end]) else { return nil }
            tail = tail[(end + 1)...]
            guard decoding else { return [] }
            guard let scalar = Unicode.Scalar(code) else { return nil }
            return Array(scalar.utf8)
        default: return nil
        }
    }

    static func hex(_ bytes: ArraySlice<UInt8>) -> UInt32? {
        guard !bytes.isEmpty else { return nil }
        var value: UInt32 = 0
        for byte in bytes {
            switch byte {
            case 48...57: value = value * 16 + UInt32(byte - 48)
            case 65...70: value = value * 16 + UInt32(byte - 55)
            case 97...102: value = value * 16 + UInt32(byte - 87)
            default: return nil
            }
            guard value <= 0x10ffff else { return nil }
        }
        return value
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
