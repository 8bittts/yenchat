// The drawer's two caches (guide-rendering: Row identity; guide-images). Shaped
// text is keyed on a row's id and revision: the render pipeline gives a row a
// new revision exactly when it rebuilds the row because the row is new or
// dirty, so a clean row reuses its shaped cells. Textures are keyed on the
// image generation, which changes whenever the image's pixels do. Each draw
// keeps only the entries its frame uses. The library never reuses a
// generation, not even in another terminal, and a row revision is unique
// across panes, so a drawer shared by several panes draws each one correctly;
// it drops one pane's entries when it draws another's, so a pane that wants
// the caches keeps its own drawer.
import CoreGraphics
import CoreText
import Foundation
@testable import YenVT

/// What the drawer shaped and uploaded, counted for the tests.
struct DrawStats: Sendable, Equatable {
    var shapedRows = 0
    var reusedRows = 0
    var texturesMade = 0
}

struct RowKey: Hashable {
    let id: [UInt64]
    let revision: UInt64
}

/// The shaped text of one row: a line per cell, nil where nothing is drawn.
typealias ShapedRow = [CTLine?]

final class DrawCaches: @unchecked Sendable {
    private let lock = NSLock()
    // Owned by lock.
    private var rows: [RowKey: ShapedRow] = [:]
    private var textures: [UInt64: CGImage] = [:]
    private var _stats = DrawStats()

    var stats: DrawStats {
        lock.lock()
        defer { lock.unlock() }
        return _stats
    }

    /// The shaped rows of a frame, shaping only rows the cache does not hold.
    func shapedRows(_ lines: [RowModel], caching: Bool, shape: (RowModel) -> ShapedRow) -> [ShapedRow] {
        lock.lock()
        defer { lock.unlock() }
        var next: [RowKey: ShapedRow] = [:]
        var out: [ShapedRow] = []
        for line in lines {
            let key = RowKey(id: line.id, revision: line.revision)
            if caching, let hit = rows[key] ?? next[key] {
                _stats.reusedRows += 1
                next[key] = hit
                out.append(hit)
                continue
            }
            let shaped = shape(line)
            _stats.shapedRows += 1
            next[key] = shaped
            out.append(shaped)
        }
        rows = caching ? next : [:]
        return out
    }

    /// The texture of one image generation, made from its pixels once.
    func texture(_ generation: UInt64, caching: Bool, make: () -> CGImage?) -> CGImage? {
        lock.lock()
        defer { lock.unlock() }
        if caching, let hit = textures[generation] { return hit }
        guard let made = make() else { return nil }
        _stats.texturesMade += 1
        if caching { textures[generation] = made }
        return made
    }

    /// Drop the textures of generations the frame no longer shows.
    func keepTextures(_ live: Set<UInt64>) {
        lock.lock()
        textures = textures.filter { live.contains($0.key) }
        lock.unlock()
    }
}
