// What the terminal holds before its first byte: the modes and default colors
// the reference sets when it creates a terminal (src/termio/Termio.zig). The
// pane sets them through ghostty_terminal_set(), not by feeding sequences to
// the parser, so nothing reaches the pty and nothing changes on the screen.
import GhosttyVt

extension RGBColor {
    var ghostty: GhosttyColorRgb { GhosttyColorRgb(r: red, g: green, b: blue) }
    init(_ color: GhosttyColorRgb) { self.init(red: color.r, green: color.g, blue: color.b) }
}

/// Only fixed terminal defaults answer OSC color queries. Cell-relative colors belong to the renderer.
public struct PaneTheme: Sendable, Equatable {
    public var foreground: RGBColor
    public var background: RGBColor
    public var cursorColors: CursorColors
    /// The terminal has no fixed cursor default without `cursor-color` or for a cell-relative fill.
    public var cursor: RGBColor? {
        guard case .rgb(let value) = cursorColors.fill else { return nil }
        return value
    }
    /// Palette entries the theme names; every other entry of the 256 keeps
    /// the library's default palette, as the reference's `palette` does.
    public var palette: [UInt8: RGBColor]
    /// Fill the other entries from the named ones (`palette-generate`); nil keeps the library's.
    var generation: Generation?

    enum Generation: Sendable { case darkToLight, harmonious }

    public var selectionColors: SelectionColors

    public init(foreground: RGBColor, background: RGBColor, cursor: RGBColor?, palette: [UInt8: RGBColor],
                selectionColors: SelectionColors = SelectionColors()) {
        self.init(foreground: foreground, background: background,
                  cursorColors: CursorColors(fill: cursor.map(TerminalColorValue.rgb)),
                  palette: palette, selectionColors: selectionColors)
    }

    init(foreground: RGBColor, background: RGBColor, cursorColors: CursorColors, palette: [UInt8: RGBColor],
         selectionColors: SelectionColors = SelectionColors()) {
        self.foreground = foreground
        self.background = background
        self.cursorColors = cursorColors
        self.palette = palette
        self.selectionColors = selectionColors
    }
}

extension TerminalCore {
    /// Mode 2027 and DEC mode 12 from the start, as Termio.zig's
    /// `default_modes` set them. Mode 2027 is a reset default
    /// (GHOSTTY_TERMINAL_OPT_MODE_DEFAULT). The library refuses a reset
    /// default for mode 12 and derives it from the default cursor blink
    /// instead: setting that applies it now, while the cursor follows its
    /// defaults, and again on each reset and each CSI 0 q, as the reference
    /// does. The reference's `cursor-style-blink` is unset by default, which
    /// blinks.
    func applyStartModes(graphemeClustering: Bool, cursorBlink: Bool?) throws {
        try perform { t in
            var config = GhosttyTerminalModeConfig()
            config.mode = ghostty_mode_new(2027, false)
            config.value = graphemeClustering
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT, &config),
                   "terminal_set(MODE_DEFAULT)")
            try applyCursorBlink(cursorBlink)
        }
    }

    func applyCursorBlink(_ cursorBlink: Bool?) throws {
        var blink = cursorBlink ?? true
        try perform { t in
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_DEFAULT_CURSOR_BLINK, &blink),
                   "terminal_set(DEFAULT_CURSOR_BLINK)")
        }
    }

    /// The shape while no program selected another one.
    func applyCursorStyle(_ style: ConfigurationValues.CursorStyle) throws {
        var value = switch style {
        case .bar: GHOSTTY_CURSOR_STYLE_BAR
        case .block: GHOSTTY_CURSOR_STYLE_BLOCK
        case .underline: GHOSTTY_CURSOR_STYLE_UNDERLINE
        case .blockHollow: GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW
        }
        try perform { t in
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_DEFAULT_CURSOR_STYLE, &value),
                   "terminal_set(DEFAULT_CURSOR_STYLE)")
        }
    }

    func applyImageStorageLimit(_ bytes: UInt64?) throws {
        guard var bytes else { return }
        try perform { t in
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &bytes),
                   "terminal_set(KITTY_IMAGE_STORAGE_LIMIT)")
        }
    }

    /// Give the terminal the theme's default colors and palette. No theme
    /// keeps the library's defaults.
    func applyTheme(_ theme: PaneTheme?) throws {
        guard let theme else { return }
        try perform { t in
            var fg = theme.foreground.ghostty
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &fg),
                   "terminal_set(COLOR_FOREGROUND)")
            var bg = theme.background.ghostty
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &bg),
                   "terminal_set(COLOR_BACKGROUND)")
            if let cursor = theme.cursor {
                var c = cursor.ghostty
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &c),
                       "terminal_set(COLOR_CURSOR)")
            } else {
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, nil),
                       "terminal_set(COLOR_CURSOR)")
            }
            cursorColors = theme.cursorColors
            selectionColors = theme.selectionColors
            var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
            palette.withUnsafeMutableBufferPointer { ghostty_color_palette_default($0.baseAddress) }
            for (index, color) in theme.palette { palette[Int(index)] = color.ghostty }
            if let generation = theme.generation, !theme.palette.isEmpty {
                var kept = GhosttyColorPaletteMask()
                withUnsafeMutableBytes(of: &kept) { bytes in
                    let words = bytes.bindMemory(to: UInt64.self)
                    for index in theme.palette.keys { words[Int(index) / 64] |= 1 << UInt64(index % 64) }
                }
                ghostty_color_palette_generate(palette, &kept, &bg, &fg, generation == .harmonious, &palette)
            }
            try palette.withUnsafeMutableBufferPointer { buf in
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, buf.baseAddress),
                       "terminal_set(COLOR_PALETTE)")
            }
        }
    }
}
