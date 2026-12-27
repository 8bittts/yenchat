import CoreText
import Foundation
import Testing
@testable import YenVT

/// The expected values follow apply and clamp in the engine's font/Metrics.zig. JetBrains Mono at 13 points and scale 2
/// has a cell of 16 by 34, its baseline at 8, its underline at 30, its strike at 18 and its face 0.2 above the bottom.
struct GridMetricsTests {
    private func grid(_ changes: GridMetrics.Adjustments) throws -> GridMetrics {
        try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2, settings: nil,
                         styles: .init(adjustments: changes)).grid
    }

    @Test func aSmallerCellLosesTheOddPixelBelowTheText() throws {
        let grid = try grid([.cellHeight: .absolute(-7)])
        let rows: [Int] = [grid.height, grid.baseline, grid.underlineTop, grid.strikeTop, grid.overlineTop]
        #expect(rows == [27, 4, 27, 15, -3])
        #expect(abs(grid.faceY + 3.8) < 1e-9)
    }

    @Test func noMeasureLeavesItsRange() throws {
        let zero = MetricModifier.percent(0), far = MetricModifier.absolute(.min)
        for change in [zero, far] {
            let changes = Dictionary(uniqueKeysWithValues: GridMetrics.Part.allCases.map { ($0, change) })
            let grid = try grid(changes)
            let sizes: [Int] = [grid.width, grid.height, grid.underlineThickness, grid.strikeThickness, grid.overlineThickness,
                                grid.boxThickness, grid.cursorThickness, grid.cursorHeight]
            #expect(sizes.allSatisfy { $0 == 1 }, "\(sizes)")
            #expect(grid.baseline == 0 && grid.underlineTop == 0 && grid.strikeTop == 0)
            #expect(grid.iconHeight == 1 && grid.iconHeightAlone == 1)
        }
    }

    @Test func linesFarOutsideTheCellStayInTheSpriteArea() throws {
        for change in [MetricModifier.absolute(.max), .absolute(.min)] {
            let parts: [GridMetrics.Part] = [.underlinePosition, .strikePosition, .overlinePosition,
                                             .underlineThickness, .strikeThickness, .overlineThickness]
            let font = try PhysicalFont(data: TextReference.font("JetBrainsMono-Regular.ttf"), points: 13, scale: 2,
                                        settings: nil, styles: .init(adjustments: Dictionary(uniqueKeysWithValues: parts.map { ($0, change) })))
            for line in [font.underline, font.strike, font.overline] {
                #expect(line.lowerBound >= -8 && line.upperBound <= 42)
            }
        }
    }
}
