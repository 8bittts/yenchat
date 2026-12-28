/// One shaped run, and the tiles that a page has for its glyphs.
final class ShapedRun {
    struct Tile {
        /// What the tile depends on beside the glyph: the character of its cell and the cells that it may cover.
        let scalar: UInt32
        let cells: Int32
        let index: Int32
    }

    let glyphs: [ShapedGlyph]
    var tiles: [Tile?]

    init(_ glyphs: [ShapedGlyph]) {
        self.glyphs = glyphs
        tiles = Array(repeating: nil, count: glyphs.count)
    }
}

/// Shaped runs of one list of faces, so text that shows again is not shaped again (font/shaper/Cache.zig).
final class ShapedRuns {
    /// The engine's cache holds 256 buckets of 8 runs.
    private static let limit = 2048
    private var runs: [TextRun: ShapedRun] = [:]
    private(set) var shapings = 0

    init() {}

    /// The same runs for another page, without the tiles of this one.
    init(_ other: ShapedRuns) {
        runs = other.runs.mapValues { ShapedRun($0.glyphs) }
        shapings = other.shapings
    }

    func shaped(_ run: TextRun, shape: (TextRun) -> [ShapedGlyph]) -> ShapedRun {
        if let known = runs[run] { return known }
        if runs.count == Self.limit { runs.removeAll(keepingCapacity: true) }
        shapings += 1
        let fresh = ShapedRun(shape(run))
        runs[run] = fresh
        return fresh
    }
}
