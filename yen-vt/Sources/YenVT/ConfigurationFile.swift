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
            case lineTooLong
            case invalidUTF8(key: String)
        }

        public let origin: Origin
        public let issue: Issue
    }

    /// Entries retain all UTF-8 assignments in source order, including unsupported settings.
    public private(set) var entries: [Entry] = []
    public private(set) var diagnostics: [Diagnostic] = []
    public private(set) var fontFeatures = FontFeatureSetting()
    public private(set) var optionAsAlt = OptionAsAltSetting()

    /// The source is a label. No paths are opened, including config-file values.
    public init(_ text: String, source: String) {
        self.init(bytes: text.utf8, source: source)
    }

    /// Malformed tokens cannot form entries. Only recognized font and Option values get diagnostics.
    public init(bytes: some Collection<UInt8>, source: String) {
        var input = Optional(bytes)
        let status = ConfigurationScanner.scan(source: source, read: {
            defer { input = nil }
            return input
        }, emit: { token in
            switch token {
            case .entry(let entry):
                consume(entry)
            case .malformed(let origin, let key, _):
                guard let name = String(validating: key, as: UTF8.self) else { return }
                switch name {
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
    }

    private mutating func consume(_ entry: Entry) {
        entries.append(entry)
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
