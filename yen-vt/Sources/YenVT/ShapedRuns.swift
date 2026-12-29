/// One shaped run, and the tiles that a page has for its glyphs.
final class ShapedRun {
    struct Tile {
        /// What the tile depends on beside the glyph: the character of its cell and the cells that it may cover.
        let scalar: UInt32
        let cells: Int32
        /// Where it goes in the cell, without its color.
        let quad: GlyphQuad
    }

    /// The ink of a plain run, in cells counted from its start.
    struct Text {
        let cells: Int
        var glyphs = [(cell: Int, quad: GlyphQuad)]()
        /// The rows that the ink reaches, counted from its own.
        var ink = 0...0
    }

    let glyphs: [ShapedGlyph]
    var tiles: [Tile?]
    /// Nil until the first use of a plain run, and for any other run.
    var text: Text?
    /// The cells of a plain run, or 0.
    let plainCells: Int

    init(_ glyphs: [ShapedGlyph], plainCells: Int = 0) {
        self.glyphs = glyphs
        self.plainCells = plainCells
        tiles = Array(repeating: nil, count: glyphs.count)
    }
}

/// Shaped runs of one list of faces, so text that shows again is not shaped again (font/shaper/Cache.zig).
final class ShapedRuns {
    private typealias Entry = (digest: UInt, run: TextRun, shaped: ShapedRun)
    /// As the engine's cache: 256 buckets of 8 runs, each with the run that showed last at its end.
    private var buckets = [[Entry]](repeating: [], count: 256)
    private(set) var shapings = 0

    init() {}

    /// The same runs for another page, without the tiles of this one.
    init(_ other: ShapedRuns) {
        buckets = other.buckets.map { $0.map { ($0.digest, $0.run, ShapedRun($0.shaped.glyphs, plainCells: $0.shaped.plainCells)) } }
        shapings = other.shapings
    }

    func shaped(_ run: TextRun, shape: (TextRun) -> [ShapedGlyph]) -> ShapedRun {
        let digest = run.digest, bucket = Int(digest & 255)
        if let place = buckets[bucket].lastIndex(where: { $0.digest == digest && $0.run == run }) {
            let known = buckets[bucket][place]
            if place + 1 < buckets[bucket].count {
                buckets[bucket].remove(at: place)
                buckets[bucket].append(known)
            }
            return known.shaped
        }
        shapings += 1
        let fresh = ShapedRun(shape(run), plainCells: run.isPlain ? (run.units.last?.cell ?? -1) + 1 : 0)
        if buckets[bucket].count == 8 { buckets[bucket].removeFirst() }
        buckets[bucket].append((digest, run, fresh))
        return fresh
    }
}
