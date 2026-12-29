/// One shaped run, and the tiles that a page has for its glyphs.
final class ShapedRun {
    struct Tile {
        /// What the tile depends on beside the glyph: the character of its cell and the cells that it may cover.
        let scalar: UInt32
        let cells: Int32
        /// Its place in the page, or below 0 before the first use.
        let place: Int32
    }

    /// The ink of a plain run.
    struct Text {
        /// The place of each glyph's tile in the page, or below 0 in a blank cell.
        var places = [Int32]()
        /// The rows that the ink reaches, counted from its own.
        var ink = 0...0
    }

    let glyphs: [ShapedGlyph]
    /// Empty until the first tile. A plain run that shows only its `text` needs none.
    var tiles = [Tile]()
    /// Nil until the first use of a plain run, and for any other run.
    var text: Text?
    /// The cells of a plain run, or 0.
    let plainCells: Int

    init(_ glyphs: [ShapedGlyph], plainCells: Int = 0) {
        self.glyphs = glyphs
        self.plainCells = plainCells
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
        let entries = buckets[bucket]
        if let place = entries.indices.last(where: { entries[$0].digest == digest && entries[$0].run == run }) {
            if place + 1 < entries.count { buckets[bucket].append(buckets[bucket].remove(at: place)) }
            return entries[place].shaped
        }
        shapings += 1
        let fresh = ShapedRun(shape(run), plainCells: run.isPlain ? (run.units.last?.cell ?? -1) + 1 : 0)
        if buckets[bucket].count == 8 { buckets[bucket].removeFirst() }
        buckets[bucket].append((digest, run, fresh))
        return fresh
    }
}
