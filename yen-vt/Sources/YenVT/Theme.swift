// What the terminal holds before its first byte: the modes and default colors
// the reference sets when it creates a terminal (src/termio/Termio.zig). The
// pane sets them through ghostty_terminal_set(), not by feeding sequences to
// the parser, so nothing reaches the pty and nothing changes on the screen.
import GhosttyVt

/// One color as the library takes it.
public struct RGBColor: Sendable, Equatable, Hashable {
    public var red: UInt8
    public var green: UInt8
    public var blue: UInt8

    public init(red: UInt8, green: UInt8, blue: UInt8) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    var ghostty: GhosttyColorRgb { GhosttyColorRgb(r: red, g: green, b: blue) }
}

/// The configured theme's default colors. Programs read them back with
/// OSC 10, 11, 12 and 4, and a reset restores them.
public struct PaneTheme: Sendable, Equatable {
    public var foreground: RGBColor
    public var background: RGBColor
    /// nil leaves the cursor color unset, as the reference does without
    /// `cursor-color`.
    public var cursor: RGBColor?
    /// Palette entries the theme names; every other entry of the 256 keeps
    /// the library's default palette, as the reference's `palette` does.
    public var palette: [UInt8: RGBColor]

    public init(foreground: RGBColor, background: RGBColor, cursor: RGBColor?, palette: [UInt8: RGBColor]) {
        self.foreground = foreground
        self.background = background
        self.cursor = cursor
        self.palette = palette
    }
}

extension TerminalCore {
    /// Set the reset defaults of mode 2027 and DEC mode 12, as Termio.zig's
    /// `default_modes` do, and the blink a cursor-style reset (CSI 0 q) uses.
    /// The reference's `cursor-style-blink` is unset by default, which blinks.
    func applyStartModes(graphemeClustering: Bool, cursorBlink: Bool?) throws {
        let blink = cursorBlink ?? true
        try perform { t in
            for (mode, value) in [(ghostty_mode_new(2027, false), graphemeClustering),
                                  (ghostty_mode_new(12, false), blink)] {
                var config = GhosttyTerminalModeConfig()
                config.mode = mode
                config.value = value
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT, &config),
                       "ghostty_terminal_set(MODE_DEFAULT)")
            }
            var resetBlink = blink
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_DEFAULT_CURSOR_BLINK, &resetBlink),
                   "ghostty_terminal_set(DEFAULT_CURSOR_BLINK)")
        }
    }

    /// Give the terminal the theme's default colors and palette. No theme
    /// keeps the library's defaults.
    func applyTheme(_ theme: PaneTheme?) throws {
        guard let theme else { return }
        try perform { t in
            var fg = theme.foreground.ghostty
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &fg),
                   "ghostty_terminal_set(COLOR_FOREGROUND)")
            var bg = theme.background.ghostty
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &bg),
                   "ghostty_terminal_set(COLOR_BACKGROUND)")
            if let cursor = theme.cursor {
                var c = cursor.ghostty
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &c),
                       "ghostty_terminal_set(COLOR_CURSOR)")
            }
            guard !theme.palette.isEmpty else { return }
            var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
            try palette.withUnsafeMutableBufferPointer { buf in
                try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE_DEFAULT, buf.baseAddress),
                       "ghostty_terminal_get(COLOR_PALETTE_DEFAULT)")
            }
            for (index, color) in theme.palette { palette[Int(index)] = color.ghostty }
            try palette.withUnsafeMutableBufferPointer { buf in
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, buf.baseAddress),
                       "ghostty_terminal_set(COLOR_PALETTE)")
            }
        }
    }
}
