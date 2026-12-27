import CoreText

/// Shaped runs of one set of faces.
final class ShapedRuns {
    private(set) var shapings = 0

    func glyphs(_ text: String, traits: UInt16, shape: () -> [CGGlyph]) -> [CGGlyph] {
        shapings += 1
        return shape()
    }
}
