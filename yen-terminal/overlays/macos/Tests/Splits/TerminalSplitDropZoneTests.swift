import Foundation
import Testing
@testable import YEN

struct TerminalSplitDropZoneTests {
    private static let square = CGSize(width: 100, height: 100)
    private static let wide = CGSize(width: 200, height: 100)
    private static let tall = CGSize(width: 100, height: 200)

    private static let points: [(CGPoint, CGSize, TerminalSplitDropZone)] = [
        // Near each edge, in a square, a wide and a tall view.
        (CGPoint(x: 50, y: 5), square, .top),
        (CGPoint(x: 50, y: 95), square, .bottom),
        (CGPoint(x: 5, y: 50), square, .left),
        (CGPoint(x: 95, y: 50), square, .right),
        (CGPoint(x: 100, y: 10), wide, .top),
        (CGPoint(x: 10, y: 50), wide, .left),
        (CGPoint(x: 50, y: 10), tall, .top),
        // Each triangle, away from its edge.
        (CGPoint(x: 20, y: 30), square, .left),
        (CGPoint(x: 80, y: 30), square, .right),
        (CGPoint(x: 20, y: 70), square, .left),
        (CGPoint(x: 80, y: 70), square, .right),
        // The corners and the center are ties.
        (CGPoint(x: 0, y: 0), square, .left),
        (CGPoint(x: 100, y: 0), square, .right),
        (CGPoint(x: 0, y: 100), square, .left),
        (CGPoint(x: 100, y: 100), square, .right),
        (CGPoint(x: 50, y: 50), square, .left),
        // Outside the view.
        (CGPoint(x: -10, y: 50), square, .left),
        (CGPoint(x: 50, y: -10), square, .top),
        (CGPoint(x: 110, y: 50), square, .right),
        (CGPoint(x: 50, y: 110), square, .bottom),
    ]

    /// The nearest edge wins. A tie goes to the left edge, then to the right edge.
    @Test(arguments: points)
    func nearestEdgeIsTheDropZone(point: CGPoint, size: CGSize, expected: TerminalSplitDropZone) {
        #expect(TerminalSplitDropZone.calculate(at: point, in: size) == expected)
    }
}
