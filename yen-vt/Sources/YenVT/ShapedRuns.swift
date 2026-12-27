/// Shaped runs of one list of faces, so text that shows again is not shaped again (font/shaper/Cache.zig).
final class ShapedRuns {
    /// The engine's cache holds 256 buckets of 8 runs.
    private static let limit = 2048
    private var runs: [TextRun: [ShapedGlyph]] = [:]
    private(set) var shapings = 0

    func glyphs(_ run: TextRun, shape: (TextRun) -> [ShapedGlyph]) -> [ShapedGlyph] {
        if let known = runs[run] { return known }
        if runs.count == Self.limit { runs.removeAll(keepingCapacity: true) }
        shapings += 1
        let glyphs = shape(run)
        runs[run] = glyphs
        return glyphs
    }
}
