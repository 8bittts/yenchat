import Foundation


/// How a pane paints its frame, with the engine's defaults (src/config/Config.zig).
struct PaintSettings: Sendable, Equatable {
    enum Bold: Sendable, Equatable {
        case color(RGBColor), bright
    }
    /// `alpha-blending`.
    enum Blending: Sendable, Equatable {
        case native, linear, corrected
    }
    /// `window-padding-color`.
    enum Padding: Sendable, Equatable {
        case background, extend, extendAlways
    }

    var bold: Bold?
    var faintOpacity = 0.5
    var minimumContrast = 1.0
    var cursorOpacity = 1.0
    var search = SearchColors()
    var padding = Padding.background
    var backgroundOpacity = 1.0
    /// `background-opacity-cells`: a color that a program chose is translucent too.
    var translucentCells = false
    /// `window-colorspace = display-p3`.
    var displayP3 = false
    var blending = Blending.native
}

/// A cell's background over the pane's.
struct Paper {
    let color: RGB
    let alpha: UInt8
    let under: RGB
}

extension PaintSettings {
    /// Only cells without a color of their own show the pane's background (renderer/generic.zig rebuildRow).
    func alpha(of cell: CellModel, mark: CellMark?) -> UInt8 {
        if mark != nil || cell.flags & StyleBit.inverse != 0 { return 255 }
        guard cell.background != nil else { return 0 }
        return translucentCells ? UInt8(255 * min(1, max(0, backgroundOpacity))) : 255
    }

    var backgroundAlpha: UInt8 { UInt8((255 * min(1, max(0, backgroundOpacity))).rounded()) }
    var faintAlpha: UInt8 { Self.alpha(faintOpacity) }
    var cursorAlpha: UInt8 { Self.alpha(cursorOpacity) }

    private static func alpha(_ opacity: Double) -> UInt8 { UInt8((255 * min(1, max(0, opacity))).rounded(.up)) }

    /// The ink of text that must stay readable (renderer/shaders/shaders.metal contrasted_color).
    func contrasted(_ ink: RGB, alpha: UInt8, over paper: Paper) -> (color: RGB, alpha: UInt8) {
        guard minimumContrast > 1 else { return (ink, alpha) }
        let cover = Double(paper.alpha) / 255
        let light = Self.luminance(paper.color) * cover
            + Self.luminance(paper.under) * Double(backgroundAlpha) / 255 * (1 - cover)
        func ratio(_ other: Double) -> Double { (max(light, other) + 0.05) / (min(light, other) + 0.05) }
        guard ratio(Self.luminance(ink) * Double(alpha) / 255) < min(21, minimumContrast) else { return (ink, alpha) }
        return (ratio(1) > ratio(0) ? RGB(255, 255, 255) : RGB(0, 0, 0), 255)
    }

    /// The shader weighs Display P3 components, so an sRGB color passes through its two matrices first.
    private static func luminance(_ color: RGB) -> Double {
        let r = linear[Int(color.r)], g = linear[Int(color.g)], b = linear[Int(color.b)]
        let x = 0.4360747 * r + 0.3850649 * g + 0.1430804 * b
        let y = 0.2225045 * r + 0.7168786 * g + 0.0606169 * b
        let z = 0.0139322 * r + 0.0971045 * g + 0.7141733 * b
        return 0.2126 * (2.40414768 * x - 0.99010704 * y - 0.39759019 * z)
            + 0.7152 * (-0.84239098 * x + 1.79905954 * y + 0.01597023 * z)
            + 0.0722 * (0.04838763 * x - 0.09752546 * y + 1.27393636 * z)
    }

    private static let linear = (0...255).map { value in
        let v = Double(value) / 255
        return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }

    /// Whether the row's color may continue above the first row or below the last (renderer/row.zig neverExtendBg).
    func extends(_ line: RowModel, over paper: RGB) -> Bool {
        guard padding == .extend else { return padding == .extendAlways }
        return !line.prompt && line.cells.allSatisfy { cell in
            guard let background = cell.background, background != paper else { return false }
            return switch cell.text.unicodeScalars.first?.value ?? 0 {
            case 0xE0B0...0xE0C8, 0xE0CA, 0xE0CC...0xE0D2, 0xE0D4: false
            default: true
            }
        }
    }

    /// Box drawing, block elements, legacy computing and Powerline (renderer/cell.zig noMinContrast).
    static func isDrawn(_ text: String) -> Bool {
        switch text.unicodeScalars.first?.value ?? 0 {
        case 0x2500...0x259F, 0x1FB00...0x1FBFF, 0x1CC00...0x1CEBF, 0xE0B0...0xE0D7: true
        default: false
        }
    }
}
