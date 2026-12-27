@testable import YenVT

struct CursorColors: Equatable {
    var fill: ConfigurationColors.TerminalColor?
    var text: ConfigurationColors.TerminalColor?
}

extension FrameModel {
    var cursorColors: CursorColors {
        get { CursorColors() }
        set {}
    }
}

extension PaneTheme {
    init(foreground: RGBColor, background: RGBColor, cursorColors: CursorColors, palette: [UInt8: RGBColor],
         selectionColors: SelectionColors = SelectionColors()) {
        var cursor: RGBColor?
        if case .rgb(let color) = cursorColors.fill { cursor = color }
        self.init(foreground: foreground, background: background, cursor: cursor, palette: palette,
                  selectionColors: selectionColors)
    }
}
