/// Colors that the drawing resolves for each cell, because the terminal keeps no role for them.
struct PanePaint: Sendable, Equatable {
    typealias Role = ConfigurationColors.TerminalColor

    var cursorColor, cursorText, selectionForeground, selectionBackground: Role?
}

extension PanePaint.Role {
    /// A cell role means the color the cell shows, so an inverse cell gives its swapped colors.
    func color(over shown: (foreground: RGB, background: RGB)) -> RGB {
        switch self {
        case .rgb(let color): RGB(color.red, color.green, color.blue)
        case .cellForeground: shown.foreground
        case .cellBackground: shown.background
        }
    }
}
