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
    private typealias Entry = (hash: Int, run: TextRun, shaped: ShapedRun)
    /// As the engine's cache: 256 buckets of 8 runs, each with the run that showed last at its end.
    private var buckets = [[Entry]](repeating: [], count: 256)
    private(set) var shapings = 0

    init() {}

    /// The same runs for another page, without the tiles of this one.
    init(_ other: ShapedRuns) {
        buckets = other.buckets.map { $0.map { ($0.hash, $0.run, ShapedRun($0.shaped.glyphs)) } }
        shapings = other.shapings
    }

    func shaped(_ run: TextRun, shape: (TextRun) -> [ShapedGlyph]) -> ShapedRun {
        let hash = run.hashValue, bucket = hash & 255
        if let place = buckets[bucket].lastIndex(where: { $0.hash == hash && $0.run == run }) {
            let known = buckets[bucket][place]
            if place + 1 < buckets[bucket].count {
                buckets[bucket].remove(at: place)
                buckets[bucket].append(known)
            }
            return known.shaped
        }
        shapings += 1
        let fresh = ShapedRun(shape(run))
        if buckets[bucket].count == 8 { buckets[bucket].removeFirst() }
        buckets[bucket].append((hash, run, fresh))
        return fresh
    }
}
