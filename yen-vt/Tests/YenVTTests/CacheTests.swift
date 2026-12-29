// The drawer's caches (guide-rendering: Row identity; guide-images): shaped
// text is keyed on row identity and the row's revision, which changes only
// when a dirty row is rebuilt, and image textures are keyed on generation.
import CoreGraphics
import Foundation
import Testing
@testable import YenVT

private let esc = "\u{1b}"

private func rgbaSquare(_ c: RGB, side: Int) -> String {
    Data((0..<(side * side)).flatMap { _ in [c.r, c.g, c.b, 255] }).base64EncodedString()
}

@Suite("Drawer caches")
struct CacheTests {
    // An unchanged frame shapes no row; a change reshapes only its rows.
    @Test func unchangedRowsAreNotShapedAgain() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        let reference = ReferenceRenderer(pane)
        let caches = reference.drawer.caches
        pane.writeOutput("one\r\ntwo\r\nthree")
        _ = try reference.draw(try pane.capture())
        #expect(caches.stats.shapedRows == 6)
        _ = try reference.draw(try pane.capture())
        #expect(caches.stats.shapedRows == 6)
        #expect(caches.stats.reusedRows == 6)
        pane.writeOutput("\r\nfour")
        _ = try reference.draw(try pane.capture())
        let shaped = caches.stats.shapedRows - 6
        #expect(shaped >= 1 && shaped < 6)
    }

    // A row rewritten in place keeps its id; the cache must still reshape it,
    // and every cached drawing must equal a drawing with no cache at all.
    @Test func cachedDrawingEqualsAFreshDrawing() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 4)
        defer { pane.close() }
        let reference = ReferenceRenderer(pane)
        let fresh = { (frame: FrameModel) throws -> [UInt8] in
            try render(frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false),
                       scale: 1).rgba
        }
        pane.writeOutput("\(esc)[1mbold\(esc)[0m aaaa")
        let first = try pane.capture()
        #expect(try reference.draw(first).rgba == fresh(first))
        pane.writeOutput("\r\(esc)[3mital\(esc)[0m bbbb")
        let second = try pane.capture()
        #expect(second.lines[0].id == first.lines[0].id)
        #expect(second.lines[0].revision != first.lines[0].revision)
        #expect(try reference.draw(second).rgba == fresh(second))
        try pane.selectionGesture(.press, x: 1, y: 1, timeNs: 1)
        try pane.selectionGesture(.drag, x: Double(second.cellWidth * 6), y: 1, timeNs: 2)
        let selected = try pane.capture()
        #expect(selected.lines[0].selection != nil)
        #expect(try reference.draw(selected).rgba == fresh(selected))
    }

    // Negative control: a drawer without the cache shapes every row again,
    // so the count above would catch a cache that stopped working.
    @Test func negativeControlUncachedDrawerShapesEveryRow() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        let uncached = CoreGraphicsDrawer(font: .systemMonospaced, caching: false)
        pane.writeOutput("one\r\ntwo")
        let frame = try pane.capture()
        _ = try render(frame, images: [:], drawer: uncached, scale: 1)
        _ = try render(frame, images: [:], drawer: uncached, scale: 1)
        #expect(uncached.caches.stats.shapedRows == 12)
        #expect(uncached.caches.stats.reusedRows == 0)
    }

    // One drawer shared by two panes draws each pane's own image: the library
    // never reuses a generation across terminals, and row revisions are
    // unique across panes, so neither cache can serve the other pane's entry.
    @Test func sharedDrawerDrawsEachPanesOwnImage() throws {
        let shared = CoreGraphicsDrawer(font: .systemMonospaced)
        func pane() throws -> Pane {
            let config = PaneConfiguration(launch: Fixture.command("sleep 10"), cols: 20, rows: 6,
                                           identity: Fixture.identity, label: "test")
            return try Pane(configuration: config, sink: EventRecorder().sink,
                            testSwitches: PaneTestSwitches())
        }
        let red = try pane()
        defer { red.close() }
        let blue = try pane()
        defer { blue.close() }
        red.writeOutput("\(esc)_Ga=T,f=32,s=8,v=8,i=5;\(rgbaSquare(RGB(255, 0, 0), side: 8))\(esc)\\")
        blue.writeOutput("\(esc)_Ga=T,f=32,s=8,v=8,i=5;\(rgbaSquare(RGB(0, 0, 255), side: 8))\(esc)\\")
        let redFrame = try red.capture()
        let blueFrame = try blue.capture()
        let redGeneration = try #require(redFrame.images.first?.generation)
        let blueGeneration = try #require(blueFrame.images.first?.generation)
        #expect(redGeneration != blueGeneration)
        #expect(Set(redFrame.lines.map(\.revision)).isDisjoint(with: blueFrame.lines.map(\.revision)))
        let first = ReferenceRenderer(red, drawer: shared)
        let second = ReferenceRenderer(blue, drawer: shared)
        #expect(try first.draw(redFrame).pixel(x: 2, y: 2) == RGB(255, 0, 0))
        #expect(try second.draw(blueFrame).pixel(x: 2, y: 2) == RGB(0, 0, 255))
        #expect(try first.draw(redFrame).pixel(x: 2, y: 2) == RGB(255, 0, 0))
        #expect(first.drawer.caches === shared.caches)
        #expect(second.drawer.caches === shared.caches)
    }

    // An unchanged image is neither copied out of the terminal nor made into
    // a texture again; a new transmission is a new generation.
    @Test func unchangedImageIsNotCopiedAgain() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 10"), cols: 20, rows: 6)
        defer { pane.close() }
        let reference = ReferenceRenderer(pane)
        let caches = reference.drawer.caches
        pane.writeOutput("\(esc)_Ga=T,f=32,s=8,v=8,i=5;\(rgbaSquare(RGB(255, 0, 0), side: 8))\(esc)\\")
        let first = try pane.capture()
        #expect(try reference.draw(first).pixel(x: 2, y: 2) == RGB(255, 0, 0))
        let again = try pane.capture()
        #expect(try reference.draw(again).pixel(x: 2, y: 2) == RGB(255, 0, 0))
        #expect(again.images.first?.generation == first.images.first?.generation)
        #expect(pane.imagePixelCopies == 1)
        #expect(caches.stats.texturesMade == 1)
        // Back to the top-left cell: the first placement moved the cursor.
        pane.writeOutput("\(esc)[H\(esc)_Ga=T,f=32,s=8,v=8,i=5;\(rgbaSquare(RGB(0, 0, 255), side: 8))\(esc)\\")
        let replaced = try pane.capture()
        #expect(replaced.images.first?.generation != first.images.first?.generation)
        #expect(try reference.draw(replaced).pixel(x: 2, y: 2) == RGB(0, 0, 255))
        #expect(pane.imagePixelCopies == 2)
        #expect(caches.stats.texturesMade == 2)
    }
}
