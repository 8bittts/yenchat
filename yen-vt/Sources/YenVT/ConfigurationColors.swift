import GhosttyVt

public struct ConfigurationColors: Sendable {
    public enum Key: String, Sendable {
        case foreground, background, palette
        case cursorColor = "cursor-color"
        case cursorText = "cursor-text"
        case selectionForeground = "selection-foreground"
        case selectionBackground = "selection-background"
        case cursorInvert = "cursor-invert-fg-bg"
        case selectionInvert = "selection-invert-fg-bg"

        fileprivate var bareValue: [UInt8]? {
            switch self {
            case .cursorInvert, .selectionInvert: Array("t".utf8)
            default: nil
            }
        }
    }

    public typealias TerminalColor = TerminalColorValue

    public enum Diagnostic: Error, Equatable {
        case valueRequired
        case invalidValue([UInt8])
        case unsupported
    }

    private static let defaultForeground = RGBColor(red: 255, green: 255, blue: 255)
    private static let defaultBackground = RGBColor(red: 0x28, green: 0x2c, blue: 0x34)

    public private(set) var foreground = defaultForeground
    public private(set) var background = defaultBackground
    public private(set) var cursorColor: TerminalColor?
    public private(set) var cursorText: TerminalColor?
    public private(set) var selectionForeground: TerminalColor?
    public private(set) var selectionBackground: TerminalColor?
    public private(set) var palette: [UInt8: RGBColor] = [:]
    /// Last successful assignment, including an explicit reset. Palette slots track their own sources.
    public private(set) var origins: [Key: ConfigurationFile.Origin] = [:]
    public private(set) var paletteOrigins: [UInt8: ConfigurationFile.Origin] = [:]

    /// A cell-relative cursor has no fixed VT color. The text and selection roles stay with the renderer.
    public var paneTheme: PaneTheme {
        let cursor: RGBColor?
        if case .rgb(let color) = cursorColor { cursor = color }
        else { cursor = nil }
        let selection = SelectionColors(foreground: selectionForeground, background: selectionBackground)
        return PaneTheme(foreground: foreground, background: background, cursor: cursor, palette: palette,
                         selectionColors: selection)
    }

    mutating func assign(_ token: [UInt8]?, to key: Key, at origin: ConfigurationFile.Origin) throws(Diagnostic) {
        guard let token = token ?? key.bareValue else { throw .valueRequired }
        switch key {
        case .foreground:
            foreground = token.isEmpty ? Self.defaultForeground : try Self.parse(token)
        case .background:
            background = token.isEmpty ? Self.defaultBackground : try Self.parse(token)
        case .cursorColor: cursorColor = try Self.terminalColor(token)
        case .cursorText: cursorText = try Self.terminalColor(token)
        case .selectionForeground: selectionForeground = try Self.terminalColor(token)
        case .selectionBackground: selectionBackground = try Self.terminalColor(token)
        case .cursorInvert, .selectionInvert:
            return try applyInversion(token, cursor: key == .cursorInvert, at: origin)
        case .palette:
            if token.isEmpty {
                palette.removeAll()
                paletteOrigins.removeAll()
            } else {
                var index: UInt8 = 0
                let color = try Self.parse(token, paletteIndex: &index)
                palette[index] = color
                paletteOrigins[index] = origin
            }
        }
        origins[key] = origin
    }

    // The old flags only assign colors when enabled. A later false does not undo an earlier true.
    private mutating func applyInversion(
        _ token: [UInt8], cursor: Bool, at origin: ConfigurationFile.Origin
    ) throws(Diagnostic) {
        switch String(decoding: token, as: UTF8.self) {
        case "0", "f", "F", "false": return
        case "1", "t", "T", "true": break
        default: throw .invalidValue(token)
        }
        if cursor {
            cursorColor = .cellForeground
            cursorText = .cellBackground
            origins[.cursorColor] = origin
            origins[.cursorText] = origin
        } else {
            selectionForeground = .cellBackground
            selectionBackground = .cellForeground
            origins[.selectionForeground] = origin
            origins[.selectionBackground] = origin
        }
    }

    private static func terminalColor(_ bytes: [UInt8]) throws(Diagnostic) -> TerminalColor? {
        if bytes.isEmpty { return nil }
        if bytes.elementsEqual("cell-foreground".utf8) { return .cellForeground }
        if bytes.elementsEqual("cell-background".utf8) { return .cellBackground }
        return .rgb(try parse(bytes))
    }

    private static func parse(
        _ bytes: [UInt8], paletteIndex: UnsafeMutablePointer<UInt8>? = nil
    ) throws(Diagnostic) -> RGBColor {
        var rgb = GhosttyColorRgb()
        let status = bytes.withUnsafeBytes { raw in
            let value = raw.bindMemory(to: CChar.self).baseAddress
            if let paletteIndex {
                return ghostty_color_parse_palette_entry(value, raw.count, paletteIndex, &rgb)
            }
            return ghostty_color_parse(value, raw.count, &rgb)
        }
        guard status != GHOSTTY_UNSUPPORTED else { throw .unsupported }
        guard status == GHOSTTY_SUCCESS else { throw .invalidValue(bytes) }
        return RGBColor(red: rgb.r, green: rgb.g, blue: rgb.b)
    }
}
