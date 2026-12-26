import Foundation
import Testing
@testable import YenVT

struct DiagonalEndpointTests {
    @Test func paddedButtCapsMatchPinnedRasterizer() throws {
        // Ghostty light diagonals, 4×4 cell with one pixel of padding on each side.
        let expected: [[UInt8]] = [
            [
                0, 0, 0, 0, 47, 127,
                0, 0, 0, 47, 223, 47,
                0, 0, 47, 223, 47, 0,
                0, 47, 223, 47, 0, 0,
                47, 223, 47, 0, 0, 0,
                111, 47, 0, 0, 0, 0,
            ],
            [
                95, 47, 0, 0, 0, 0,
                47, 223, 47, 0, 0, 0,
                0, 47, 223, 47, 0, 0,
                0, 0, 47, 223, 47, 0,
                0, 0, 0, 47, 223, 47,
                0, 0, 0, 0, 47, 127,
            ],
            [
                95, 47, 0, 0, 47, 127,
                47, 223, 47, 47, 223, 47,
                0, 47, 229, 229, 47, 0,
                0, 47, 229, 229, 47, 0,
                47, 223, 47, 47, 223, 47,
                111, 47, 0, 0, 47, 127,
            ],
        ]
        for (index, plane) in expected.enumerated() {
            let (bounds, pixels) = try GlyphPage.diagonal(0x2571 + UInt32(index), width: 4, height: 4, light: 1)
            #expect(bounds == CGRect(x: -1, y: -1, width: 6, height: 6))
            #expect(pixels == plane)
        }
    }
}
