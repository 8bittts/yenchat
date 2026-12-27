import Dispatch
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct ConcurrentFontTests {
    @Test func independentlyStyledPagesKeepTheirOwnMasks() throws {
        let grids = try InkFixture.cases()
        try #require(grids.count == 4)
        let inputs = grids.map { ($0.data, CGFloat($0.points), $0.scale) }
        let workers = 32
        let uploads = Mutex([Int: [GlyphUpload]]())
        let failures = Mutex([String]())
        DispatchQueue.concurrentPerform(iterations: workers) { i in
            do {
                let (data, points, scale) = inputs[i % inputs.count]
                let face = try PhysicalFont(data: data, points: points, scale: scale)
                let page = try GlyphPage(raster: .physical(face))
                let masks = try (0...3).compactMap { style -> GlyphUpload? in
                    let tile = try page.tile("M", flags: UInt16(style))
                    return page.pending.first { $0.tile == tile }
                }
                uploads.withLock { $0[i] = masks }
            } catch {
                failures.withLock { $0.append(String(describing: error)) }
            }
        }
        let errors = failures.withLock { $0 }
        try #require(errors.isEmpty)
        let results = uploads.withLock { $0 }
        for i in 0..<workers {
            let masks = try #require(results[i])
            try #require(masks.count == 4)
            for upload in masks {
                let tile = upload.tile
                try #require(!tile.intrinsicColor && upload.pixels.count == tile.width * tile.height)
                try #require(upload.pixels.contains { $0 != 0 })
            }
            try checkRegular(grids[i % grids.count], masks[0])
        }
    }

    private func checkRegular(_ grid: InkFixture, _ upload: GlyphUpload) throws {
        let tile = upload.tile
        var actual = [UInt8](repeating: 0, count: grid.w * grid.h)
        for y in 0..<tile.height where (0..<grid.h).contains(y + tile.dy) {
            for x in 0..<tile.width where (0..<grid.w).contains(x + tile.dx) {
                actual[(y + tile.dy) * grid.w + x + tile.dx] = upload.pixels[y * tile.width + x]
            }
        }
        let expected = try grid.reference(77)
        #expect(actual.elementsEqual(expected))
    }
}
