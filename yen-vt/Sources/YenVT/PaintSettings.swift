import CoreGraphics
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
    /// `background-blur` is one of the macOS glass styles.
    var glass = false
    /// `background-opacity-cells`: a color that a program chose is translucent too.
    var translucentCells = false
    /// `window-colorspace = display-p3`.
    var displayP3 = false
    var blending = Blending.native
    var picture: BackgroundImage.Placement?
}

extension PaintSettings {
    /// Only cells without a color of their own show the pane's background (renderer/generic.zig rebuildRow).
    func alpha(of cell: CellModel, mark: CellMark?) -> UInt8 {
        if mark != nil || cell.flags & StyleBit.inverse != 0 { return 255 }
        guard cell.background != nil else { return 0 }
        return translucentCells ? UInt8(255 * Self.share(backgroundOpacity)) : 255
    }

    var colorSpace: CGColorSpace? { CGColorSpace(name: displayP3 ? CGColorSpace.displayP3 : CGColorSpace.sRGB) }
    var backgroundAlpha: UInt8 { glass ? 0 : UInt8((255 * Self.share(backgroundOpacity)).rounded()) }
    var faintAlpha: UInt8 { Self.alpha(faintOpacity) }
    var cursorAlpha: UInt8 { Self.alpha(cursorOpacity) }

    private static func alpha(_ opacity: Double) -> UInt8 { UInt8((255 * share(opacity)).rounded(.up)) }
    /// NaN counts as 1, as in the engine (renderer/generic.zig DerivedConfig).
    private static func share(_ opacity: Double) -> Double { .maximum(0, .minimum(1, opacity)) }

    /// The background that text blends with: the cell's color over the pane's (shaders.metal cell_text_vertex).
    func paper(_ color: RGB, alpha: UInt8, over under: RGB) -> RGB {
        guard alpha < 255, minimumContrast > 1 || blending == .corrected else { return color }
        let cover = Double(alpha) / 255, rest = (1 - cover) * Double(backgroundAlpha) / 255
        func mixed(_ channel: KeyPath<RGB, UInt8>) -> UInt8 {
            Self.encoded(Self.linear[Int(color[keyPath: channel])] * cover + Self.linear[Int(under[keyPath: channel])] * rest)
        }
        return RGB(mixed(\.r), mixed(\.g), mixed(\.b))
    }

    /// The ink of text that must stay readable (renderer/shaders/shaders.metal contrasted_color).
    func contrasted(_ ink: RGB, alpha: UInt8, over paper: RGB) -> (color: RGB, alpha: UInt8) {
        guard minimumContrast > 1 else { return (ink, alpha) }
        let light = luminance(paper)
        func ratio(_ other: Double) -> Double { (max(light, other) + 0.05) / (min(light, other) + 0.05) }
        guard ratio(luminance(ink) * Double(alpha) / 255) < min(21, minimumContrast) else { return (ink, alpha) }
        return (ratio(1) > ratio(0) ? RGB(255, 255, 255) : RGB(0, 0, 0), 255)
    }

    private func luminance(_ color: RGB) -> Double {
        (weights * SIMD3(Self.linear[Int(color.r)], Self.linear[Int(color.g)], Self.linear[Int(color.b)])).sum()
    }

    /// The shader weighs Display P3 components, so an sRGB color passes through its two matrices first.
    var weights: SIMD3<Double> { displayP3 ? Self.wideWeights : Self.standardWeights }
    private static let wideWeights = SIMD3(0.2126, 0.7152, 0.0722)
    private static let standardWeights = {
        let xyz = SIMD3(2.40414768, -0.99010704, -0.39759019) * wideWeights.x
            + SIMD3(-0.84239098, 1.79905954, 0.01597023) * wideWeights.y
            + SIMD3(0.04838763, -0.09752546, 1.27393636) * wideWeights.z
        return SIMD3(0.4360747, 0.3850649, 0.1430804) * xyz.x + SIMD3(0.2225045, 0.7168786, 0.0606169) * xyz.y
            + SIMD3(0.0139322, 0.0971045, 0.7141733) * xyz.z
    }()

    private static func encoded(_ light: Double) -> UInt8 {
        UInt8((255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * pow(light, 1 / 2.4) - 0.055)).rounded())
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
