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

    /// 8 runs, with the one that showed last at the end.
    private struct Bucket {
        var entries = [Entry]()

        mutating func find(_ digest: UInt, _ run: TextRun) -> ShapedRun? {
            var place = entries.count - 1
            while place >= 0, entries[place].digest != digest || entries[place].run != run { place -= 1 }
            guard place >= 0 else { return nil }
            while place + 1 < entries.count {
                entries.swapAt(place, place + 1)
                place += 1
            }
            return entries[place].shaped
        }

        mutating func add(_ entry: Entry) {
            if entries.count == 8 { entries.removeFirst() }
            entries.append(entry)
        }
    }

    /// As the engine's cache: 256 buckets.
    private var buckets = [Bucket](repeating: Bucket(), count: 256)
    private(set) var shapings = 0

    init() {}

    /// The same runs for another page, without the tiles of this one.
    init(_ other: ShapedRuns) {
        buckets = other.buckets.map { bucket in
            Bucket(entries: bucket.entries.map {
                ($0.digest, $0.run, ShapedRun($0.shaped.glyphs, plainCells: $0.shaped.plainCells))
            })
        }
        shapings = other.shapings
    }

    func shaped(_ run: TextRun, shape: (TextRun) -> [ShapedGlyph]) -> ShapedRun {
        let digest = run.digest, bucket = Int(digest & 255)
        if let known = buckets[bucket].find(digest, run) { return known }
        shapings += 1
        let fresh = ShapedRun(shape(run), plainCells: run.isPlain ? (run.units.last?.cell ?? -1) + 1 : 0)
        buckets[bucket].add((digest, run, fresh))
        return fresh
    }
}
