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
            case optionAsAlt(OptionAsAltSetting.Diagnostic)
            case fontFeatureValueRequired
            case fontVariation(FontVariationSetting.Face, FontVariationSetting.Diagnostic)
            case lineTooLong
            case invalidUTF8(key: String)
        }

        public let origin: Origin
        public let issue: Issue
    }

    /// Entries retain all UTF-8 assignments in source order, including unsupported settings.
    public private(set) var entries: [Entry] = []
    // Byte-string actions can carry values that cannot appear in the UTF-8 entry list.
    private(set) var bindingTokens: [ConfigurationScanner.Token] = []
    public private(set) var diagnostics: [Diagnostic] = []
    public private(set) var fontFeatures = FontFeatureSetting()
    public private(set) var fontVariations = FontVariationSetting()
    public private(set) var optionAsAlt = OptionAsAltSetting()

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
        }, observe: { _ in })
    }

    init() {}

    mutating func append<Chunk: Collection<UInt8>>(
        source: String, read: () throws -> Chunk?, observe: (ConfigurationScanner.Token) -> Void
    ) -> ConfigurationScanner.Status {
        let status = ConfigurationScanner.scan(source: source, read: read, emit: { token in
            observe(token)
            switch token {
            case .entry(let entry):
                if entry.key == "keybind" || entry.key == "key-remap" { bindingTokens.append(token) }
                consume(entry)
            case .malformed(let origin, let key, let value):
                guard let name = String(validating: key, as: UTF8.self) else { return }
                if let face = FontVariationSetting.Face(rawValue: name) {
                    consumeVariation(value, face: face, origin: origin)
                    return
                }
                switch name {
                case "keybind", "key-remap":
                    bindingTokens.append(token)
                case "font-family", "font-family-bold", "font-family-italic", "font-family-bold-italic",
                     "font-style", "font-style-bold", "font-style-italic", "font-style-bold-italic",
                     "font-feature", "font-size", "font-codepoint-map", "macos-option-as-alt":
                    diagnostics.append(Diagnostic(origin: origin, issue: .invalidUTF8(key: name)))
                default: break
                }
            }
        })
        if case .lineTooLong(let origin) = status {
            diagnostics.append(Diagnostic(origin: origin, issue: .lineTooLong))
        }
        return status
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
        if let face = FontVariationSetting.Face(rawValue: entry.key) {
            consumeVariation(entry.value.map { Array($0.utf8) }, face: face, origin: entry.origin)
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
