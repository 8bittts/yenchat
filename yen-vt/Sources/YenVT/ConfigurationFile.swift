public struct ConfigurationFile: Sendable {
    public struct Origin: Equatable, Sendable {
        public let source: String
        public let line: Int
    }

    public struct Entry: Equatable, Sendable {
        public let origin: Origin
        public let key: String
        public let value: String?
    }

    public struct Diagnostic: Equatable, Sendable {
        public enum Issue: Equatable, Sendable {
            case color(ConfigurationColors.Key, ConfigurationColors.Diagnostic)
            case optionAsAlt(OptionAsAltSetting.Diagnostic)
            case fontValueRequired(key: String)
            case fontFeatureValueRequired
            case fontVariation(FontVariationSetting.Face, FontVariationSetting.Diagnostic)
            case lineTooLong
            case invalidUTF8(key: String)
        }

        public let origin: Origin
        public let issue: Issue
    }

    enum InputKind: Sendable { case configuration, theme }

    /// One input that ended, in load order.
    struct LoadedFile: Equatable, Sendable {
        /// Where the engine resolves relative paths when the input ends. A theme and an input without bytes have none.
        let folder: [UInt8]?
        /// The number of tokens up to the end of this input.
        let tokenEnd: Int
        /// The words after `-e`, which the engine applies when the command line ends.
        var command: [[UInt8]]?
    }

    /// Every assignment in source order, including the ones that are not UTF-8.
    private(set) var tokens: [ConfigurationScanner.Token] = []
    private(set) var loadedFiles: [LoadedFile] = []
    public private(set) var diagnostics: [Diagnostic] = []
    public private(set) var colors = ConfigurationColors()
    public private(set) var fonts = ConfigurationFonts()
    public private(set) var fontFeatures = FontFeatureSetting()
    public private(set) var fontVariations = FontVariationSetting()
    public private(set) var optionAsAlt = OptionAsAltSetting()

    /// The UTF-8 assignments in source order, including unsupported settings.
    public var entries: [Entry] {
        tokens.compactMap { if case .entry(let entry) = $0 { entry } else { nil } }
    }

    /// The engine logs oversized lines without adding them to its settings errors.
    public var errors: [Diagnostic] { diagnostics.filter { $0.issue != .lineTooLong } }

    /// The source is a label. No paths are opened, including config-file values.
    public init(_ text: String, source: String) {
        self.init(bytes: text.utf8, source: source)
    }

    /// Malformed binding settings retain their bytes for diagnostics and byte-string actions.
    public init(bytes: some Collection<UInt8>, source: String) {
        var input = Optional(bytes)
        _ = append(source: source, read: {
            defer { input = nil }
            return input
        })
    }

    init() {}

    mutating func append<Chunk: Collection<UInt8>>(
        source: String, kind: InputKind = .configuration, folder: [UInt8]? = nil,
        read: () throws -> Chunk?, observe: (ConfigurationScanner.Token) -> Void = { _ in }
    ) -> ConfigurationScanner.Status {
        var isEmpty = true
        let status = ConfigurationScanner.scan(source: source, stripBOM: kind == .configuration, read: {
            let chunk = try read()
            if let chunk, !chunk.isEmpty { isEmpty = false }
            return chunk
        }) { token in
            observe(token)
            accept(token)
        }
        if kind == .configuration, case .lineTooLong(let origin) = status {
            diagnostics.append(Diagnostic(origin: origin, issue: .lineTooLong))
        }
        loadedFiles.append(.init(folder: isEmpty ? nil : folder, tokenEnd: tokens.count))
        return status
    }

    mutating func append(
        _ arguments: ConfigurationArguments, folder: [UInt8], observe: (ConfigurationScanner.Token) -> Void
    ) {
        for token in arguments.tokens {
            observe(token)
            accept(token)
        }
        loadedFiles.append(.init(folder: folder, tokenEnd: tokens.count, command: arguments.command))
    }

    mutating func replay(_ overrides: ConfigurationFile) {
        let start = tokens.count
        let known = diagnostics
        overrides.tokens.forEach { accept($0) }
        // The same tokens give the same diagnostics, and only the first read knows about an oversized line.
        diagnostics = known + overrides.diagnostics
        loadedFiles += overrides.loadedFiles.map { .init(folder: $0.folder, tokenEnd: start + $0.tokenEnd) }
        // The engine replays every file before the command (`loadRecursiveFiles`).
        if let command = overrides.loadedFiles.lazy.compactMap(\.command).first {
            loadedFiles.append(.init(folder: nil, tokenEnd: tokens.count, command: command))
        }
    }

    private mutating func accept(_ token: ConfigurationScanner.Token) {
        tokens.append(token)
        switch token {
        case .entry(let entry): consume(entry)
        case .malformed(let origin, let key, let value):
            guard let name = String(validating: key, as: UTF8.self) else { return }
            if let key = ConfigurationColors.Key(rawValue: name) {
                consumeColor(value, key: key, origin: origin)
                return
            }
            if let face = FontVariationSetting.Face(rawValue: name) {
                consumeVariation(value, face: face, origin: origin)
                return
            }
            if ConfigurationFonts.Key(name) != nil || name == "font-feature" || name == "macos-option-as-alt" {
                diagnostics.append(Diagnostic(origin: origin, issue: .invalidUTF8(key: name)))
            }
        }
    }

    private mutating func consumeColor(_ value: [UInt8]?, key: ConfigurationColors.Key, origin: Origin) {
        do {
            try colors.assign(value, to: key, at: origin)
        } catch {
            diagnostics.append(Diagnostic(origin: origin, issue: .color(key, error)))
        }
    }

    private mutating func consumeVariation(_ token: [UInt8]?, face: FontVariationSetting.Face, origin: Origin) {
        do {
            try fontVariations.assign(token, to: face)
        } catch {
            diagnostics.append(Diagnostic(origin: origin, issue: .fontVariation(face, error)))
        }
    }

    private mutating func consume(_ entry: Entry) {
        if let key = ConfigurationColors.Key(rawValue: entry.key) {
            consumeColor(entry.value.map { Array($0.utf8) }, key: key, origin: entry.origin)
            return
        }
        if let face = FontVariationSetting.Face(rawValue: entry.key) {
            consumeVariation(entry.value.map { Array($0.utf8) }, face: face, origin: entry.origin)
            return
        }
        if let key = ConfigurationFonts.Key(entry.key) {
            guard let value = entry.value else {
                diagnostics.append(Diagnostic(origin: entry.origin, issue: .fontValueRequired(key: entry.key)))
                return
            }
            fonts.assign(value, to: key, at: entry.origin)
            return
        }
        switch entry.key {
        case "font-feature":
            guard let value = entry.value else {
                diagnostics.append(Diagnostic(origin: entry.origin, issue: .fontFeatureValueRequired))
                return
            }
            fontFeatures.assign(value)
        case "macos-option-as-alt":
            do {
                try optionAsAlt.assign(entry.value)
            } catch {
                diagnostics.append(Diagnostic(origin: entry.origin, issue: .optionAsAlt(error)))
            }
        default: break
        }
    }
}
