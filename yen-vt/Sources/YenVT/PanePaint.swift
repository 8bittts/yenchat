/// Colors that the drawing resolves for each cell, because the terminal keeps no role for them.
struct PanePaint: Sendable, Equatable {
    typealias Role = ConfigurationColors.TerminalColor

    var cursorColor, cursorText, selectionForeground, selectionBackground: Role?
}
