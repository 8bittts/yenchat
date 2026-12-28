/// Writes values and errors as the engine's `+show-config` and diagnostics do. Each character is one byte.
enum Shown {
    typealias Values = ConfigurationValues
    struct Located { let source: String, line: Int, text: String }

    static func latin(_ bytes: some Sequence<UInt8>) -> String {
        String(String.UnicodeScalarView(bytes.map { Unicode.Scalar($0) }))
    }

    /// The bytes of a text in which each character is one byte.
    static func bytes(_ latin: String) -> [UInt8] {
        latin.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) }
    }

    /// The words a person sees: a byte outside UTF-8 becomes a replacement character.
    static func text(_ latin: String) -> String { String(decoding: bytes(latin), as: UTF8.self) }

    /// The engine gives an error of a path no place and no key. The reader names the line that set the path.
    static func unplaced(_ theme: ConfigurationTheme.Resolution, _ diagnostics: [Values.Diagnostic]) -> [String] {
        messages(theme).filter { $0.1.hasPrefix(" ") }.map { String($0.1.dropFirst()) } + diagnostics.compactMap {
            if case .path = $0.issue { String(decoding: $0.message, as: UTF8.self) } else { nil }
        }
    }

    /// The errors with a key, which the engine places on their line.
    static func placed(_ theme: ConfigurationTheme.Resolution) -> [Located] {
        messages(theme).filter { !$0.1.hasPrefix(" ") }.map {
            Located(source: $0.0.source, line: $0.0.line, text: latin($0.1.utf8))
        }
    }

    private static func messages(_ theme: ConfigurationTheme.Resolution) -> [(ConfigurationFile.Origin, String)] {
        theme.diagnostics.filter(\.isError).map { ($0.origin, $0.message) }
            + theme.traversalDiagnostics.filter(\.isError).map { ($0.origin, $0.message) }
    }

    static func located(_ diagnostic: Values.Diagnostic) -> Located {
        let key = diagnostic.key.isEmpty ? " " : latin(diagnostic.key) + ": "
        return Located(source: diagnostic.origin?.source ?? "", line: diagnostic.origin?.line ?? 0,
                       text: key + latin(diagnostic.message))
    }

    private static let keys = Dictionary(uniqueKeysWithValues: Values.Key.allCases.map { ("\($0)", $0.rawValue) })

    static func lines(of values: Values) -> [String: [String]] {
        var result: [String: [String]] = [:]
        for child in Mirror(reflecting: values).children {
            guard let label = child.label, let key = keys[label] else { continue }
            let mirror = Mirror(reflecting: child.value)
            let value: Any? = mirror.displayStyle == .optional ? mirror.children.first?.value : child.value
            if value is Values.Links { continue }
            if let size = value as? Values.QuickTerminalSize {
                let parts = [size.primary, size.secondary].compactMap(\.self).map(text)
                if !parts.isEmpty { result[key] = [parts.joined(separator: ",")] }
                continue
            }
            let lines = value.map(items) ?? [""]
            result[key] = lines.isEmpty ? [""] : lines
            if let number = value.flatMap(number) { result[key + "#c"] = [number] }
        }
        return result
    }

    private static func number(_ value: Any) -> String? {
        switch value {
        case let value as Values.Duration: String(value.milliseconds)
        case let value as any ConfigurationFlags: String(value.rawValue)
        case let value as Values.BackgroundBlur: String(value.radius)
        default: nil
        }
    }

    private static func items(_ value: Any) -> [String] {
        switch value {
        case let list as Values.Paths: list.items.map(text)
        case let list as Values.Variables: list.items.map { latin($0.name.bytes) + "=" + latin($0.value.bytes) }
        case let list as Values.Inputs:
            list.items.map { source in
                switch source {
                case .raw(let text): "raw:" + latin(text.bytes)
                case .path(let text): "path:" + latin(text.bytes)
                }
            }
        case let list as Values.FontCodepoints: list.items.map { range($0.range) + "=" + latin($0.family.bytes) }
        case let list as Values.ClipboardCodepoints:
            list.items.map { item in
                switch item.replacement {
                case .codepoint(let value): range(item.range) + "=" + codepoint(value)
                case .text(let text): range(item.range) + "=" + latin(text.bytes)
                }
            }
        case let list as Values.PaletteCommands: list.items.map(command)
        default: [text(value)]
        }
    }

    private static func command(_ command: Values.PaletteCommand) -> String {
        let description = command.description.bytes.isEmpty ? "" : ",description:\"\(escaped(command.description))\""
        return "title:\"\(escaped(command.title))\"\(description),action:\"\(latin(command.action.bytes))\""
    }

    private static func escaped(_ text: Values.Text) -> String {
        // Only bytes that are not UTF-8 take the hexadecimal form.
        var rest = text.bytes[...]
        var result = ""
        while !rest.isEmpty {
            let length = (1...4).first { String(validating: rest.prefix($0), as: UTF8.self) != nil }
            result += length.map { $0 == 1 ? escaped(rest.first!) : latin(rest.prefix($0)) }
                ?? "\\x" + String(rest.first!, radix: 16)
            rest = rest.dropFirst(length ?? 1)
        }
        return result
    }

    private static func escaped(_ byte: UInt8) -> String {
        switch byte {
        case 0x0a: "\\n"
        case 0x0d: "\\r"
        case 0x09: "\\t"
        case 0x22: "\\\""
        case 0x5c: "\\\\"
        case 0..<0x20, 0x7f: "\\x" + (byte < 16 ? "0" : "") + String(byte, radix: 16)
        default: latin([byte])
        }
    }

    static func codepoint(_ value: UInt32) -> String {
        let digits = String(value, radix: 16, uppercase: true)
        return "U+" + String(repeating: "0", count: max(0, 4 - digits.count)) + digits
    }

    private static func range(_ range: ClosedRange<UInt32>) -> String {
        range.count == 1 ? codepoint(range.lowerBound) : codepoint(range.lowerBound) + "-" + codepoint(range.upperBound)
    }

    static func text(_ value: Any) -> String {
        switch value {
        case let value as Values.Text: latin(value.bytes)
        case let value as Values.Path: (value.optional ? "?" : "") + latin(value.bytes)
        case let value as any ConfigurationNames: value.rawValue
        case let value as any ConfigurationFlags: flags(value)
        case let value as Float: ConfigurationFloat.decimal(value)
        case let value as Double: ConfigurationFloat.decimal(value)
        case let value as RGBColor: color(value)
        case let value as ConfigurationColors.TerminalColor: terminal(value)
        case let value as Values.BoldColor: if case .color(let rgb) = value { color(rgb) } else { "bright" }
        case let value as Values.ColorList: value.colors.map(color).joined(separator: ",")
        case let value as Values.Limit: value.value.map { String($0) } ?? "unlimited"
        case let value as Values.Duration: duration(value.nanoseconds)
        case let value as Values.MetricModifier: metric(value)
        case let value as Values.MouseScrollMultiplier:
            "precision:" + ConfigurationFloat.decimal(value.precision)
                + ",discrete:" + ConfigurationFloat.decimal(value.discrete)
        case let value as Values.WindowPadding:
            value.topLeft == value.bottomRight ? "\(value.topLeft)" : "\(value.topLeft),\(value.bottomRight)"
        case let value as Values.QuickTerminalSize.Size:
            switch value {
            case .percentage(let share): ConfigurationFloat.decimal(share) + "%"
            case .pixels(let pixels): "\(pixels)px"
            }
        case let value as Values.BackgroundBlur: blur(value)
        case let value as Values.SelectionWordChars:
            latin(value.scalars.dropFirst().compactMap(Unicode.Scalar.init).flatMap { Array($0.utf8) })
        case let value as Values.Command:
            switch value {
            case .direct(let words): "direct:" + words.map { latin($0.bytes) }.joined(separator: " ")
            case .shell(let line): latin(line.bytes)
            }
        case let value as Values.WorkingDirectory:
            switch value {
            case .home: "home"
            case .inherit: "inherit"
            case .path(let path): latin(path.bytes)
            }
        default: "\(value)"
        }
    }

    private static func flags<Flags: ConfigurationFlags>(_ value: Flags) -> String {
        Flags.names.enumerated().map { value.rawValue & 1 << UInt32($0) == 0 ? "no-\($1)" : $1 }.joined(separator: ",")
    }

    static func color(_ color: RGBColor) -> String {
        "#" + [color.red, color.green, color.blue].map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
    }

    static func terminal(_ color: ConfigurationColors.TerminalColor) -> String {
        switch color {
        case .rgb(let rgb): Shown.color(rgb)
        case .cellForeground: "cell-foreground"
        case .cellBackground: "cell-background"
        }
    }

    private static func metric(_ value: Values.MetricModifier) -> String {
        switch value {
        case .percent(let factor): ConfigurationFloat.decimal((factor - 1) * 100) + "%"
        case .absolute(let pixels): String(pixels)
        }
    }

    private static func blur(_ value: Values.BackgroundBlur) -> String {
        switch value {
        case .false: "false"
        case .true: "true"
        case .glassRegular: "macos-glass-regular"
        case .glassClear: "macos-glass-clear"
        case .radius(let radius): String(radius)
        }
    }

    static func duration(_ nanoseconds: UInt64) -> String {
        var rest = nanoseconds
        var parts: [String] = []
        for unit in Values.Duration.units where unit.name != "us" && rest >= unit.factor {
            parts.append("\(rest / unit.factor)" + latin(unit.name.utf8))
            rest %= unit.factor
        }
        return parts.joined(separator: " ")
    }
}

/// The settings that the other types of the reader own. Key bindings and remaps have value tests of their own.
struct Owned {
    var values: [String: [String]] = [:]
    var errors: [Shown.Located] = []

    init(_ theme: ConfigurationTheme.Resolution, bindings: ConfigurationBindings, palette: [String]) {
        let file = theme.file
        addColors(file.colors, palette: palette)
        for face in FontVariationSetting.Face.allCases {
            let suffix = face.rawValue.dropFirst("font-variation".count)
            values["font-family\(suffix)"] = file.fonts[face].families.map { Shown.latin($0.name.utf8) }
            let style = switch file.fonts[face].style {
            case .default: "default"
            case .disabled: "false"
            case .named(let name): Shown.latin(name.utf8)
            }
            values["font-style\(suffix)"] = [style]
            values[face.rawValue] = file.fontVariations[face].map {
                Shown.latin($0.tag) + "=" + ConfigurationFloat.decimal($0.value)
            }
        }
        values["font-feature"] = Self.features(file.fontFeatures)
        // Only an unset key follows the keyboard layout.
        let layouts = [nil, "com.apple.keylayout.US"].map { file.optionAsAlt.resolved(layoutID: $0) }
        let option = layouts[0] == layouts[1] ? "\(layouts[0])" : ""
        values["macos-option-as-alt"] = [["none": "false", "both": "true"][option] ?? option]
        values["theme"] = [theme.reference.map { pair in
            let (light, dark) = (Shown.latin(pair.light), Shown.latin(pair.dark))
            return light == dark ? light : "light:\(light),dark:\(dark)"
        } ?? ""]
        for key in values.keys where values[key] == [] { values[key] = [""] }
        addErrors(theme, bindings)
    }

    /// The other types say only that a value is wrong, so the engine's words for it are here.
    static func message(_ text: String, key: String, value: String) -> String {
        guard text == "invalid value" else { return text }
        if key.hasSuffix("-invert-fg-bg") { return "unknown field" }
        let slot = value.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        if key == "palette", slot.count == 2,
           let number: Int64 = ConfigurationInteger.parse(ConfigurationScanner.trim(Array(slot[0].utf8)[...])),
           UInt8(exactly: number) == nil {
            return "unknown error error.Overflow"
        }
        return "invalid value \"\(value)\""
    }

    static func features(_ lines: [String]) -> [String] {
        var setting = FontFeatureSetting()
        for line in lines where !line.isEmpty { setting.assign(line) }
        return features(setting)
    }

    private static func features(_ setting: FontFeatureSetting) -> [String] {
        let features = setting.resolved(includingDefaults: false).map { "\(Shown.latin($0.tag))=\($0.value)" }
        return features.isEmpty ? [""] : features
    }

    private mutating func addColors(_ colors: ConfigurationColors, palette: [String]) {
        values["foreground"] = [Shown.color(colors.foreground)]
        values["background"] = [Shown.color(colors.background)]
        values["cursor-color"] = [colors.cursorColor.map(Shown.terminal) ?? ""]
        values["cursor-text"] = [colors.cursorText.map(Shown.terminal) ?? ""]
        values["selection-foreground"] = [colors.selectionForeground.map(Shown.terminal) ?? ""]
        values["selection-background"] = [colors.selectionBackground.map(Shown.terminal) ?? ""]
        // The reader keeps only the slots a file names. The library owns the rest.
        values["palette"] = palette.enumerated().map { slot, line in
            colors.palette[UInt8(slot)].map { "\(slot)=\(Shown.color($0))" } ?? line
        }
    }

    private mutating func addErrors(_ theme: ConfigurationTheme.Resolution, _ bindings: ConfigurationBindings) {
        for error in theme.file.errors {
            add(error.origin, Self.required(error.issue))
        }
        for error in bindings.diagnostics {
            switch error.issue {
            case .valueRequired: add(error.origin, true)
            case .invalidRemap: add(error.origin, false)
            case .invalidFormat: add(error.origin, false, name: "InvalidFormat")
            case .invalidAction: add(error.origin, false, name: "InvalidAction")
            }
        }
    }

    private static func required(_ issue: ConfigurationFile.Diagnostic.Issue) -> Bool {
        switch issue {
        case .color(_, .valueRequired), .optionAsAlt(.valueRequired), .fontVariation(_, .valueRequired),
             .fontValueRequired, .fontFeatureValueRequired: true
        default: false
        }
    }

    private mutating func add(_ origin: ConfigurationFile.Origin, _ required: Bool, name: String? = nil) {
        let text = required ? "value required" : name.map { "unknown error error.\($0)" } ?? "invalid value"
        errors.append(.init(source: origin.source, line: origin.line, text: text))
    }
}
