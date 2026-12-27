@testable import YenVT

struct SelectionColors: Equatable {
    var foreground: ConfigurationColors.TerminalColor?
    var background: ConfigurationColors.TerminalColor?
}

extension FrameModel {
    var selectionColors: SelectionColors {
        get { SelectionColors() }
        set {}
    }
}

extension PaneTheme {
    var selectionColors: SelectionColors { SelectionColors() }

    init(foreground: RGBColor, background: RGBColor, cursor: RGBColor?, palette: [UInt8: RGBColor],
         selectionColors: SelectionColors) {
        self.init(foreground: foreground, background: background, cursor: cursor, palette: palette)
    }
}
