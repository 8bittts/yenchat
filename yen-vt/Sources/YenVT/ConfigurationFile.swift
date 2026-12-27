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

    struct ReadFailure: Sendable {
        let kind: InputKind
        let origin: Origin
        let cause: any Error
    }

    /// One input that ended, in load order.
    struct LoadedFile: Equatable, Sendable {
        let source: String
        let kind: InputKind
        /// The file gave no bytes.
        let isEmpty: Bool
        /// The number of tokens up to the end of this file.
        let tokenEnd: Int
    }

    // Keep positions for records omitted from the UTF-8 view, without storing every entry twice.
    private enum Omission: Sendable {
        case malformed(ConfigurationScanner.Token)
        case lineTooLong(Origin)
    }

    /// Entries retain all UTF-8 assignments in source order, including unsupported settings.
    public private(set) var entries: [Entry] = []
    private var omissions: [(offset: Int, record: Omission)] = []
    // Byte-string actions can carry values that cannot appear in the UTF-8 entry list.
    private(set) var bindingTokens: [ConfigurationScanner.Token] = []
    private(set) var loadedFiles: [LoadedFile] = []
    // Extra context for existing read warnings. A theme and a root can share a path and line.
    private(set) var readFailures: [ReadFailure] = []
    public private(set) var diagnostics: [Diagnostic] = []
    public private(set) var colors = ConfigurationColors()
    public private(set) var fonts = ConfigurationFonts()
    public private(set) var fontFeatures = FontFeatureSetting()
    public private(set) var fontVariations = FontVariationSetting()
    public private(set) var optionAsAlt = OptionAsAltSetting()

    /// Every assignment in source order, including the ones that are not UTF-8.
    var tokens: [ConfigurationScanner.Token] {
        var result: [ConfigurationScanner.Token] = []
        var next = 0
        for (offset, record) in omissions {
            result += entries[next..<offset].map { .entry($0) }
            next = offset
            if case .malformed(let token) = record { result.append(token) }
        }
        return result + entries[next...].map { .entry($0) }
    }

    private var tokenCount: Int {
        entries.count + omissions.count { if case .malformed = $0.record { true } else { false } }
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
        source: String, kind: InputKind = .configuration,
        read: () throws -> Chunk?, observe: (ConfigurationScanner.Token) -> Void = { _ in }
    ) -> ConfigurationScanner.Status {
        var isEmpty = true
        let status = ConfigurationScanner.scan(
            source: source, stripBOM: kind == .configuration,
            read: {
                let chunk = try read()
                if let chunk, !chunk.isEmpty { isEmpty = false }
                return chunk
            },
            onReadFailure: { origin, error in
                readFailures.append(.init(kind: kind, origin: origin, cause: error))
            }
        ) { token in
            observe(token)
            accept(token)
        }
        if kind == .configuration, case .lineTooLong(let origin) = status { lineTooLong(origin) }
        loadedFiles.append(.init(source: source, kind: kind, isEmpty: isEmpty, tokenEnd: tokenCount))
        return status
    }

    private mutating func lineTooLong(_ origin: Origin) {
        omissions.append((entries.count, .lineTooLong(origin)))
        diagnostics.append(Diagnostic(origin: origin, issue: .lineTooLong))
    }

    mutating func replay(_ overrides: ConfigurationFile) {
        readFailures.append(contentsOf: overrides.readFailures)
        let start = tokenCount
        loadedFiles += overrides.loadedFiles.map {
            .init(source: $0.source, kind: $0.kind, isEmpty: $0.isEmpty, tokenEnd: start + $0.tokenEnd)
        }
        var remaining = overrides.entries[...]
        for (offset, record) in overrides.omissions {
            while remaining.startIndex < offset { accept(.entry(remaining.removeFirst())) }
            switch record {
            case .malformed(let token): accept(token)
            case .lineTooLong(let origin): lineTooLong(origin)
            }
        }
        for entry in remaining { accept(.entry(entry)) }
    }

    private mutating func accept(_ token: ConfigurationScanner.Token) {
        switch token {
        case .entry(let entry):
            if entry.key == "keybind" || entry.key == "key-remap" { bindingTokens.append(token) }
            consume(entry)
        case .malformed(let origin, let key, let value):
            omissions.append((entries.count, .malformed(token)))
            guard let name = String(validating: key, as: UTF8.self) else { return }
            if let key = ConfigurationColors.Key(rawValue: name) {
                consumeColor(value, key: key, origin: origin)
                return
            }
            if let face = FontVariationSetting.Face(rawValue: name) {
                consumeVariation(value, face: face, origin: origin)
                return
            }
            if name == "keybind" || name == "key-remap" {
                bindingTokens.append(token)
            } else if ConfigurationFonts.Key(name) != nil || name == "font-feature" || name == "font-size"
                        || name == "font-codepoint-map" || name == "macos-option-as-alt" {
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
        entries.append(entry)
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
