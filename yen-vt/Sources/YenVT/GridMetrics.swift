import CoreGraphics

/// One change to a measure of the grid, as Modifier in the engine's font/Metrics.zig.
enum MetricModifier: Equatable, Sendable {
    /// The new size for each unit of the old one, so 1.2 is 20 percent more.
    case percent(Double)
    case absolute(Int32)

    fileprivate func apply(_ value: CGFloat) -> CGFloat {
        switch self {
        case .percent(let factor): value * (factor > 0 ? factor : 0)
        case .absolute(let pixels): value + CGFloat(pixels)
        }
    }
}

/// The cell and its lines in physical pixels. Lines count from the top of the cell, the baseline from the bottom.
/// The rules are calc, apply and clamp in the engine's font/Metrics.zig.
struct GridMetrics: Equatable {
    enum Part: CaseIterable {
        case cellHeight, cellWidth, baseline, underlinePosition, underlineThickness, strikePosition, strikeThickness
        case overlinePosition, overlineThickness, boxThickness, cursorThickness, cursorHeight, iconHeight
    }
    typealias Adjustments = [Part: MetricModifier]

    private(set) var width, height, baseline: Int
    private(set) var underlineTop, underlineThickness, strikeTop, strikeThickness: Int
    private(set) var overlineTop = 0, overlineThickness, boxThickness: Int
    private(set) var cursorThickness = 1, cursorHeight: Int
    let faceWidth, faceHeight: CGFloat
    private(set) var faceY, iconHeight, iconHeightAlone: CGFloat

    init(_ face: FaceMetrics, adjusting changes: Adjustments = [:]) {
        // The face is in the middle of the rounded cell.
        let h = face.lineHeight.rounded(), natural = face.lineGap / 2 - face.descent
        let bottom = (natural - (h - face.lineHeight) / 2).rounded()
        (faceWidth, faceHeight, faceY) = (max(1, face.cellWidth), max(1, face.lineHeight), bottom - natural)
        (iconHeight, iconHeightAlone) = (face.lineHeight, (2 * face.capHeight + face.lineHeight) / 3)
        width = max(1, Self.pixels(face.cellWidth.rounded()))
        height = max(1, Self.pixels(h))
        baseline = Self.pixels(bottom)
        let line = max(1, Self.pixels(face.underlineThickness.rounded(.up)))
        underlineTop = Self.pixels((h - bottom - face.underlinePosition).rounded())
        strikeTop = Self.pixels((h - bottom - face.strikePosition).rounded())
        (underlineThickness, overlineThickness, boxThickness, cursorHeight) = (line, line, line, height)
        strikeThickness = max(1, Self.pixels(face.strikeThickness.rounded(.up)))
        for part in Part.allCases { changes[part].map { apply($0, to: part) } }
    }

    private static func pixels(_ value: CGFloat, from low: CGFloat = 0) -> Int {
        value.isNaN ? 0 : Int(min(max(value, low), 65535))
    }

    private mutating func apply(_ change: MetricModifier, to part: Part) {
        func size(_ value: Int, atLeast low: Int = 1) -> Int { max(low, Self.pixels(change.apply(CGFloat(value)).rounded())) }
        switch part {
        case .cellWidth: width = size(width)
        case .cellHeight: setHeight(size(height))
        case .baseline: baseline = size(baseline, atLeast: 0)
        case .underlinePosition: underlineTop = size(underlineTop, atLeast: 0)
        case .underlineThickness: underlineThickness = size(underlineThickness)
        case .strikePosition: strikeTop = size(strikeTop, atLeast: 0)
        case .strikeThickness: strikeThickness = size(strikeThickness)
        case .overlinePosition: overlineTop = Self.pixels(change.apply(CGFloat(overlineTop)).rounded(), from: -65535)
        case .overlineThickness: overlineThickness = size(overlineThickness)
        case .boxThickness: boxThickness = size(boxThickness)
        case .cursorThickness: cursorThickness = size(cursorThickness)
        case .cursorHeight: cursorHeight = size(cursorHeight)
        case .iconHeight:
            iconHeight = max(1, change.apply(iconHeight))
            iconHeightAlone = max(1, change.apply(iconHeightAlone))
        }
    }

    /// Adds half of the change above the text and half below. An odd pixel goes to the side that needs it more.
    private mutating func setHeight(_ new: Int) {
        let half = CGFloat(new - height) / 2
        let high = faceY - (CGFloat(height) - faceHeight) / 2 > 0
        let above = Int(half.rounded(high ? .up : .down)), below = Int(half.rounded(high ? .down : .up))
        height = new
        baseline = max(0, baseline + below)
        faceY += CGFloat(below)
        underlineTop = max(0, underlineTop + above)
        strikeTop = max(0, strikeTop + above)
        overlineTop += above
    }
}
