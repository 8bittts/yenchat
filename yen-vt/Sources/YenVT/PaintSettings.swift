/// How a pane paints its frame, with the engine's defaults (src/config/Config.zig).
struct PaintSettings: Sendable, Equatable {
    enum Bold: Sendable, Equatable {
        case color(RGBColor), bright
    }

    var bold: Bold?
    var faintOpacity = 0.5
    var minimumContrast = 1.0
    var cursorOpacity = 1.0
    var search = SearchColors()
}
