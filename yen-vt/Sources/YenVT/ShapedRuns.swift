import CoreText

/// Shaped runs of one set of faces, so text that shows again is not shaped again (font/shaper/Cache.zig).
final class ShapedRuns {
    private struct Key: Hashable {
        let text: String
        let traits: UInt16
    }

    /// The engine's cache holds 256 buckets of 8 runs.
    private static let limit = 2048
    private var runs: [Key: [CGGlyph]] = [:]
    private(set) var shapings = 0

    func glyphs(_ text: String, traits: UInt16, shape: () -> [CGGlyph]) -> [CGGlyph] {
        let key = Key(text: text, traits: traits)
        if let known = runs[key] { return known }
        if runs.count == Self.limit { runs.removeAll(keepingCapacity: true) }
        shapings += 1
        let glyphs = shape()
        runs[key] = glyphs
        return glyphs
    }
}
