import Darwin
import GhosttyVt

/// The colored lists of `+list-colors` and `+list-keybinds` on a terminal.
extension CLISystem {
    /// The width of the terminal that shows the output, or nil when a file or a program gets it.
    var columns: Int? {
        guard isTerminal(output) else { return nil }
        var size = winsize()
        return ioctl(output, TIOCGWINSZ, &size) == 0 && size.ws_col > 0 ? Int(size.ws_col) : 80
    }

    func list(_ colors: [(name: String, color: RGBColor)], columns width: Int) {
        let longest = colors.map(\.name.count).max() ?? 0
        let columns = max(1, (width + 2) / (longest + 15))
        let step = colors.count / columns + 1
        output((0..<step).map { row in
            stride(from: row, to: colors.count, by: step).map { index in
                let (name, color) = colors[index]
                let rgb = "2;\(color.red);\(color.green);\(color.blue)"
                let padding = String(repeating: " ", count: longest - name.count)
                return "\(name)\(padding) = " + Self.styled(Shown.color(color), "38;" + rgb) + " "
                    + Self.styled("  ", "38;\(rgb);48;\(rgb)")
            }.joined(separator: "  ") + "\n"
        }.joined())
    }

    func list(_ bindings: CLIBindings) {
        let rows = bindings.rows.map { row in
            (table: row.table.isEmpty ? "" : row.table + "/", chord: Self.chord(row.chord), actions: row.actions)
        }
        let width = (rows.map { Self.width($0.table) }.max() ?? 0) + (rows.map(\.chord.width).max() ?? 0) + 3
        output(rows.map { row in
            let padding = String(repeating: " ", count: width - Self.width(row.table) - row.chord.width)
            let actions = row.actions.map(Self.action).joined(separator: Self.styled(", ", "2"))
            return Self.styled(row.table, "90") + row.chord.text + padding + actions + "\n"
        }.joined())
    }

    private static func chord(_ steps: [CLIBindings.Step]) -> (text: String, width: Int) {
        let names = [(GHOSTTY_MODS_SUPER, "super", "31"), (GHOSTTY_MODS_CTRL, "ctrl ", "32"),
                     (GHOSTTY_MODS_ALT, "alt  ", "33"), (GHOSTTY_MODS_SHIFT, "shift", "34")]
        let keys = steps.map { step in
            let held = names.filter { step.mods & UInt16($0.0) != 0 }
            return (text: held.map { styled($0.1, $0.2) + " + " }.joined() + printable(step.key),
                    width: held.count * 8 + width(step.key))
        }
        return (keys.map(\.text).joined(separator: styled("  >  ", "1;36")),
                keys.map(\.width).reduce(0, +) + (keys.count - 1) * 5)
    }

    private static func action(_ text: String) -> String {
        guard let colon = text.firstIndex(of: ":") else { return printable(text) }
        return printable(text[..<colon]) + styled(":", "2") + styled(text[text.index(after: colon)...], "35")
    }

    private static func styled(_ text: some StringProtocol, _ codes: String) -> String {
        text.isEmpty ? "" : "\u{1b}[\(codes)m\(printable(text))\u{1b}[0m"
    }

    /// A configuration can hold any character, and a control character would act on the terminal.
    private static func printable(_ text: some StringProtocol) -> String {
        String(String.UnicodeScalarView(text.unicodeScalars.filter { $0.properties.generalCategory != .control }))
    }

    private static func width(_ text: String) -> Int {
        text.unicodeScalars.reduce(0) { $0 + Int(ghostty_unicode_codepoint_width($1.value)) }
    }
}
