import Foundation

struct PhysicalPaneSettings: Sendable {
    var features = FontFeatureSetting()
    var styles = PhysicalFont.Styles()

    func measure(data: Data, points: CGFloat, scale: Int) throws -> PhysicalFont {
        let face = try PhysicalFont(data: data, points: points, scale: scale,
                                    settings: PaneFontFeatures(features), styles: styles)
        // A bad alternate must fail before the host resizes the PTY or replaces its surface.
        if styles.bold != nil { _ = try face.styled(.bold) }
        if styles.italic != nil { _ = try face.styled(.italic) }
        if styles.boldItalic != nil { _ = try face.styled(.boldItalic) }
        return face
    }
}

extension PhysicalPaneSettings {
    /// The caller matches the faces and supplies the regular face at measurement.
    init(configuration: ConfigurationFile, values: ConfigurationValues = .init(),
         bold: Data? = nil, italic: Data? = nil, boldItalic: Data? = nil) {
        let made = values.fontSyntheticStyle
        let synthetic: [(FontVariationSetting.Face, Bool)] = [
            (.bold, made.contains(.bold)), (.italic, made.contains(.italic)), (.boldItalic, made.contains(.boldItalic))]
        let disabled = FontVariationSetting.Face.allCases.filter { configuration.fonts[$0].style == .disabled }
        let adjustments: [GridMetrics.Part: MetricModifier?] = [
            .cellWidth: values.adjustCellWidth, .cellHeight: values.adjustCellHeight, .baseline: values.adjustFontBaseline,
            .underlinePosition: values.adjustUnderlinePosition, .underlineThickness: values.adjustUnderlineThickness,
            .strikePosition: values.adjustStrikethroughPosition, .strikeThickness: values.adjustStrikethroughThickness,
            .overlinePosition: values.adjustOverlinePosition, .overlineThickness: values.adjustOverlineThickness,
            .cursorThickness: values.adjustCursorThickness, .cursorHeight: values.adjustCursorHeight,
            .boxThickness: values.adjustBoxThickness, .iconHeight: values.adjustIconHeight]
        self.init(features: configuration.fontFeatures, styles: .init(
            variations: configuration.fontVariations, bold: bold, italic: italic, boldItalic: boldItalic,
            synthetic: Set(synthetic.filter(\.1).map(\.0)), disabled: Set(disabled),
            adjustments: adjustments.compactMapValues { $0 },
            thicken: values.fontThicken ? values.fontThickenStrength : nil,
            codepoints: values.fontCodepointMap.items.map { .init(characters: $0.range, family: $0.family.string) },
            breaksAtCursor: values.fontShapingBreak.contains(.cursor)))
    }
}

struct PhysicalPaneLayout {
    let data: Data
    let points: CGFloat
    let font: PhysicalFont
    let size: CGSize
    let insets: NSEdgeInsets
    let balance: PhysicalViewGeometry.Balance
    let geometry: PhysicalViewGeometry

    init?(data: Data, points: CGFloat, scale: Int, size: CGSize, insets: NSEdgeInsets,
          balance: PhysicalViewGeometry.Balance = .false, settings: PhysicalPaneSettings = .init()) throws {
        guard [size.width, size.height, insets.top, insets.left, insets.bottom, insets.right]
            .allSatisfy({ $0.isFinite && $0 >= 0 }) else {
            throw VTError.host("Invalid physical pane bounds")
        }
        let face = try settings.measure(data: data, points: points, scale: scale)
        let bounds = CGRect(origin: .zero, size: size)
        guard let fit = try PhysicalViewGeometry.fitting(bounds: bounds, insets: insets, balance: balance, font: face) else {
            return nil
        }
        self.data = data
        self.points = points
        font = face
        self.size = size
        self.insets = insets
        self.balance = balance
        geometry = fit
    }
}

/// The content rectangle is in flipped view points after leading and top insets.
/// The font must have been measured at the supplied backing scale.
struct PhysicalViewGeometry: Equatable, Sendable {
    let scale: Int
    /// The pane assigns the revision when it commits this fit.
    private(set) var grid: Geometry
    private(set) var layerFrame: CGRect
    /// The part of the view that the pane paints, on whole pixels.
    private(set) var canvas: CGRect
    let drawableSize: CGSize
    /// Unused right and bottom space in points, including fractional pixels.
    let padding: CGSize

    init(content: CGRect, font: PhysicalFont, scale: Int) throws {
        guard let fit = try Self(fitting: content, font: font, scale: scale) else {
            throw VTError.host("The physical view needs at least one cell")
        }
        self = fit
    }

    private init?(fitting content: CGRect, font: PhysicalFont, scale: Int) throws {
        guard scale == 1 || scale == 2, scale == font.displayScale,
              content.origin.x.isFinite, content.origin.y.isFinite else {
            throw VTError.host("Invalid physical view origin or scale")
        }
        let factor = CGFloat(scale)
        func fit(_ points: CGFloat, cell: Int) throws -> UInt16 {
            guard let pixels = Int(exactly: (points * factor).rounded(.down)),
                  pixels / cell <= Int(UInt16.max) / cell else {
                throw VTError.host("Physical grid does not fit the view or PTY winsize")
            }
            return UInt16(clamping: pixels / cell)
        }
        let cols = try fit(content.size.width, cell: font.width)
        let rows = try fit(content.size.height, cell: font.height)
        guard cols > 0, rows > 0 else { return nil }
        self.scale = scale
        grid = Geometry(cols: cols, rows: rows, cellWidth: UInt32(font.width), cellHeight: UInt32(font.height))
        drawableSize = CGSize(width: CGFloat(grid.widthPixels), height: CGFloat(grid.heightPixels))
        let size = CGSize(width: drawableSize.width / factor, height: drawableSize.height / factor)
        layerFrame = CGRect(origin: content.origin, size: size)
        canvas = layerFrame
        padding = CGSize(width: content.size.width - size.width, height: content.size.height - size.height)
    }

    typealias Balance = ConfigurationValues.WindowPaddingBalance

    /// Insets cover whole pixels, or the layer would sit between two of them.
    static func padding(_ insets: NSEdgeInsets, scale: Int) -> NSEdgeInsets {
        NSEdgeInsets(top: whole(insets.top, scale: scale), left: whole(insets.left, scale: scale),
                     bottom: whole(insets.bottom, scale: scale), right: whole(insets.right, scale: scale))
    }

    private static func whole(_ length: CGFloat, scale: Int) -> CGFloat {
        (length * CGFloat(scale)).rounded(.down) / CGFloat(scale)
    }

    static func fitting(bounds: CGRect, insets given: NSEdgeInsets, balance: Balance = .false,
                        font: PhysicalFont) throws -> Self? {
        let insets = padding(given, scale: font.displayScale)
        func usable(_ length: CGFloat, minus margin: CGFloat) -> CGFloat {
            let exact = length - margin
            let scale = CGFloat(font.displayScale)
            let snapped = (exact * scale).rounded() / scale
            // Recover an exact pixel boundary only when the original outer length round-trips.
            return snapped + margin == length ? snapped : exact
        }
        let content = CGRect(x: bounds.minX + insets.left, y: bounds.minY + insets.top,
                             width: usable(bounds.width, minus: insets.left + insets.right),
                             height: usable(bounds.height, minus: insets.top + insets.bottom))
        guard var fit = try fitting(content, font: font) else { return nil }
        if balance != .false { fit.balance(in: bounds, insets: insets, capped: balance == .true) }
        fit.canvas = CGRect(origin: bounds.origin, size: CGSize(
            width: max(fit.layerFrame.maxX - bounds.minX, whole(bounds.width, scale: font.displayScale)),
            height: max(fit.layerFrame.maxY - bounds.minY, whole(bounds.height, scale: font.displayScale))))
        return fit
    }

    var margins: Margins {
        func pixels(_ length: CGFloat) -> Int { Int((length * CGFloat(scale)).rounded()) }
        return Margins(left: pixels(layerFrame.minX - canvas.minX), top: pixels(layerFrame.minY - canvas.minY),
                       right: pixels(canvas.maxX - layerFrame.maxX), bottom: pixels(canvas.maxY - layerFrame.maxY))
    }

    /// Split the free space evenly (src/renderer/size.zig balancePadding). Capped keeps the first row near the top.
    private mutating func balance(in bounds: CGRect, insets: NSEdgeInsets, capped: Bool) {
        let scale = CGFloat(scale)
        func half(_ length: CGFloat, _ cells: CGFloat) -> CGFloat {
            max(0, (((length * scale).rounded(.down) - cells) / 2).rounded(.down))
        }
        let left = half(bounds.width, drawableSize.width)
        var top = half(bounds.height, drawableSize.height)
        if capped {
            let sides = (insets.left * scale).rounded(.down) + (insets.right * scale).rounded(.down)
            top = min(top, ((sides + CGFloat(grid.cellWidth)) / 2).rounded(.down))
        }
        layerFrame.origin = CGPoint(x: bounds.minX + left / scale, y: bounds.minY + top / scale)
    }

    static func fitting(_ content: CGRect, font: PhysicalFont) throws -> Self? {
        try Self(fitting: content, font: font, scale: font.displayScale)
    }

    mutating func commit(to pane: Pane) throws -> Bool {
        try pane.core.perform { _ in
            if pane.renderHoldActive { return false }
            var request = grid
            request.revision = pane.core.geometry.revision
            if request != pane.core.geometry {
                try pane.fitDisplay(request)
            }
            grid = pane.core.geometry
            return true
        }
    }

    func imeRect(column: Int, row: Int) -> CGRect? {
        guard (0..<Int(grid.cols)).contains(column), (0..<Int(grid.rows)).contains(row) else { return nil }
        let width = CGFloat(grid.cellWidth) / CGFloat(scale)
        let height = CGFloat(grid.cellHeight) / CGFloat(scale)
        return CGRect(x: layerFrame.origin.x + CGFloat(column) * width,
                      y: layerFrame.origin.y + CGFloat(row) * height, width: width, height: height)
    }

    /// Drags may leave the grid. The gesture and mouse encoders apply different clipping rules.
    func selectionPoint(_ point: CGPoint) throws -> CGPoint {
        let x = (point.x - layerFrame.origin.x) * CGFloat(scale)
        let y = (point.y - layerFrame.origin.y) * CGFloat(scale)
        guard Int(exactly: x.rounded(.towardZero)) != nil, Int(exactly: y.rounded(.towardZero)) != nil else {
            throw VTError.host("Invalid physical selection point")
        }
        return CGPoint(x: x, y: y)
    }

    func mousePoint(_ point: CGPoint) throws -> (x: Float, y: Float) {
        let pixels = try selectionPoint(point)
        let x = Float(pixels.x), y = Float(pixels.y)
        // SGR pixel mode rounds the Float position to a signed 32-bit integer.
        guard Int32(exactly: x.rounded()) != nil, Int32(exactly: y.rounded()) != nil else {
            throw VTError.host("Invalid physical mouse point")
        }
        return (x, y)
    }
}
