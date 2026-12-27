import Foundation
import Metal
import Testing
@testable import YenVT

@Suite("VT glyph atlas")
struct GlyphAtlasTests {
    @Test func atlasSeparatesStylesAndPreservesOverhang() throws {
        for scale in [1, 2] {
            let page = try GlyphPage(font: .systemMonospaced, scale: scale, side: 512)
            let a = try page.tile("A", flags: 0)
            let same = try page.tile("A", flags: 8)
            let bold = try page.tile("A", flags: 1)
            let accent = try page.tile("a\u{301}\u{301}\u{301}", flags: 0)
            #expect(a == same)
            #expect(a != bold)
            #expect(accent.dy < 0)
            #expect(page.pending.count == 3)
            #expect(page.pending.allSatisfy { $0.pixels.contains(where: { $0 != 0 }) })
        }
    }

    // One cell must not stop the frame, so text larger than the page keeps the part around its cell.
    @Test func atlasCropsOverflowWithoutReplacingExistingGlyphs() throws {
        let page = try GlyphPage(font: .systemMonospaced, scale: 1, side: 32)
        let first = try page.tile("W", flags: 0)
        let long = try page.tile(String(repeating: "W", count: 32), flags: 0)
        #expect(long.width == 32 && long.dx <= 0 && long.y >= first.y + first.height)
        let again = try page.tile("W", flags: 0)
        #expect(first == again)
        #expect(page.pending.count == 2)
    }

    @Test func fullAtlasKeepsEveryEarlierTile() throws {
        let page = try GlyphPage(font: .systemMonospaced, scale: 1, side: 32)
        var placed: [String: GlyphTile] = [:]
        var filled = false
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" {
            do {
                placed[String(letter)] = try page.tile(String(letter), flags: 0)
            } catch is GlyphPage.Full {
                filled = true
                break
            }
        }
        try #require(filled && placed.count > 1)
        for (text, tile) in placed {
            let again = try page.tile(text, flags: 0)
            #expect(again == tile)
        }
        #expect(page.pending.count == placed.count)
    }

    @Test func atlasMatchesReferenceAtBothScales() throws {
        let pane = try Fixture.pane(Fixture.command("sleep 30"), cols: 24, rows: 8)
        defer { pane.close() }
        for scale in [1, 2] {
            let page = try GlyphPage(font: .systemMonospaced, scale: scale)
            for glyph in ["A", "W", "a\u{301}\u{301}\u{301}", "█", "한", "🙂", "🧑🏽‍💻", "g", "é", "e\u{301}", "⎯"] {
                pane.writeOutput("\u{1b}[?25l\u{1b}[2J\u{1b}[3;4H\(glyph)")
                let frame = try pane.capture()
                let cell = frame.lines[2].cells[3]
                let tile = try page.tile(cell.text, flags: cell.flags)
                let bytes = try #require(page.pending.first { $0.tile == tile }).pixels
                let target = FrameModel(cols: frame.cols, rows: frame.rows,
                    cellWidth: frame.cellWidth, cellHeight: frame.cellHeight,
                    background: RGB(0,0,0), foreground: RGB(255,255,255), cursorColor: nil,
                    lines: frame.lines, cursor: nil, images: [], dirty: "full",
                    rowsRebuilt: frame.rows, rowsReused: 0, held: false)
                let reference = try pane.draw(target, scale: CGFloat(scale))
                var output = [UInt8](repeating: 0, count: reference.rgba.count)
                for i in stride(from: 3, to: output.count, by: 4) { output[i] = 255 }
                for py in 0..<tile.height {
                    for px in 0..<tile.width {
                        let x = 3 * frame.cellWidth * scale + tile.dx + px
                        let y = 2 * frame.cellHeight * scale + tile.dy + py
                        let start = 4 * (y * reference.width + x)
                        let offset = (py * tile.width + px) * tile.depth
                        for c in 0..<3 { output[start+c] = bytes[offset + (tile.intrinsicColor ? c : 0)] }
                    }
                }
                #expect(output.elementsEqual(reference.rgba), "Glyph \(glyph) scale \(scale)")
            }
        }
    }

    @Test func atlasTextureContainsTheRasterizedGlyphs() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let queue = try #require(device.makeCommandQueue())
        let atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: 2, side: 32)
        let page = atlas.page
        var expected = [GlyphUpload]()
        for text in ["A", "한", "🙂", "B", "🧩", "😺", "W", "金", "🔥"] {
            _ = try page.tile(text, flags: 0)
            expected.append(contentsOf: page.pending)
            let commands = try #require(queue.makeCommandBuffer())
            try atlas.encodeUploads(into: commands)
            let masks = atlas.masks, colors = atlas.colors
            let base = masks.width * masks.height
            let length = base + colors.width * colors.height * 4
            let readback = try #require(device.makeBuffer(length: length, options: .storageModeShared))
            let blit = try #require(commands.makeBlitCommandEncoder())
            for (texture, offset, depth) in [(masks, 0, 1), (colors, base, 4)] {
                blit.copy(from: texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
                          sourceSize: MTLSize(width: texture.width, height: texture.height, depth: 1), to: readback,
                          destinationOffset: offset, destinationBytesPerRow: texture.width * depth, destinationBytesPerImage: 0)
            }
            blit.endEncoding()
            commands.commit()
            commands.waitUntilCompleted()
            try #require(commands.status == .completed)
            #expect(page.pending.isEmpty)
            let bytes = UnsafeRawBufferPointer(start: readback.contents(), count: readback.length)
            for upload in expected {
                let tile = upload.tile
                for row in 0..<tile.height {
                    let width = tile.width * tile.depth
                    let side = tile.intrinsicColor ? colors.width : masks.width
                    let offset = (tile.intrinsicColor ? base : 0) + ((tile.y + row) * side + tile.x) * tile.depth
                    #expect(bytes[offset..<(offset + width)].elementsEqual(upload.pixels[(row * width)..<((row + 1) * width)]))
                }
            }
        }
        #expect(atlas.masks.width > 32 && atlas.colors.width > 32)
        #expect(atlas.masks.pixelFormat == .r8Unorm)
        #expect(atlas.colors.pixelFormat == .rgba8Unorm)
    }
}
