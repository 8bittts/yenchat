import Foundation
import Metal
import Testing

@testable import YenVT

@Suite("VT glyph damage")
struct GlyphDamageTests {
    @Test func partialTextureMatchesEachFullDraw() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let queue = try #require(device.makeCommandQueue())
        let pass = try GlyphPass(device: device)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 24, rows: 8)
        defer { pane.close() }
        var previous: GlyphPresentation?
        for scale in [1, 2] {
            var atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: scale, side: 32)
            let f = try pane.capture()
            let width = f.cols * f.cellWidth * scale
            let height = f.rows * f.cellHeight * scale
            let desc = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: .rgba8Unorm, width: width, height: height, mipmapped: false)
            desc.usage = .renderTarget
            desc.storageMode = .shared
            var texture = try #require(device.makeTexture(descriptor: desc))
            let full = try #require(device.makeTexture(descriptor: desc))
            var partial = 0
            for (label, escape) in Self.trace {
                pane.writeOutput("\u{1b}" + escape)
                if label == "skip" { _ = try pane.capture() }
                if label == "new page" {
                    atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: scale)
                }
                if label == "new texture" { texture = try #require(device.makeTexture(descriptor: desc)) }
                let snapshot = try pane.capture()
                var frame = FrameModel(
                    cols: f.cols, rows: f.rows, cellWidth: f.cellWidth, cellHeight: f.cellHeight,
                    background: RGB(18, 32, 55), foreground: RGB(206, 117, 49), cursorColor: nil,
                    lines: snapshot.lines, cursor: snapshot.cursor, images: [], dirty: snapshot.dirty,
                    rowsRebuilt: snapshot.rowsRebuilt, rowsReused: snapshot.rowsReused, held: false)
                if label == "select" { frame.lines[3].selection = 3...14 }
                frame.focused = label != "unfocused"
                frame.cursorBlinkOn = label != "blink"
                let reference = try render(
                    frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false),
                    scale: CGFloat(scale))
                if label == "unfocused" {
                    let cursor = try #require(frame.cursor)
                    for x in [cursor.x * f.cellWidth * scale, (cursor.x + 1) * f.cellWidth * scale - 1] {
                        for y in [cursor.y * f.cellHeight * scale, (cursor.y + 1) * f.cellHeight * scale - 1] {
                            let offset = (y * width + x) * 4
                            #expect(Array(reference.rgba[offset..<(offset + 4)]) == [206, 117, 49, 255])
                        }
                    }
                }
                let commands = try #require(queue.makeCommandBuffer())
                let next = try pass.encode(frame, atlas: atlas, into: texture, commands: commands, previous: previous)
                try pass.encode(frame, atlas: atlas, into: full, commands: commands)
                commands.commit()
                commands.waitUntilCompleted()
                try #require(commands.status == .completed)
                previous = next
                let rows = next.layout.rows
                if label == "idle" { #expect(rows.isEmpty) }
                if label == "new page" || label == "new texture" { #expect(rows.count == f.rows) }
                if !rows.isEmpty && rows.count < f.rows { partial += 1 }
                let data = pixels(texture)
                let fresh = pixels(full)
                #expect(data.elementsEqual(fresh), "Partial Metal draw differs from full Metal draw at \(label), \(scale)x")
                let differences = data.indices.filter { data[$0] != reference.rgba[$0] }
                #expect(
                    differences.count == 0, "Scale \(scale) \(label) rows \(rows) first bytes \(differences.prefix(4))")
            }
            #expect(partial > 0)
        }
    }

    private func pixels(_ texture: any MTLTexture) -> [UInt8] {
        var data = [UInt8](repeating: 0, count: texture.width * texture.height * 4)
        data.withUnsafeMutableBytes { raw in
            texture.getBytes(raw.baseAddress!, bytesPerRow: texture.width * 4,
                             from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0)
        }
        return data
    }

    private static let trace = [
        ("start", "[?25l\u{1b}[0m\u{1b}[2J\u{1b}[4;2Ha\u{301}\u{301}\u{301}█"),
        ("upper", "[3;12H한🙂"), ("lower", "[5;1Hff"), ("skip", "[3;1H███"),
        ("move", "[1;1H"), ("idle", "[0m"), ("erase", "[4;1H\u{1b}[2K"),
        ("edge", "[1;1Ha\u{301}\u{301}\u{301}"), ("color", "[4;4H\u{1b}[44;32;1;3mWWW金"),
        ("inverse", "[7mtest"), ("hidden", "[8mhide"), ("select", "[0m"),
        ("restore", "[0m"), ("block", "[?25h\u{1b}[1 q\u{1b}[4;4H"),
        ("blink", "[0m"), ("unfocused", "[0m"), ("underline", "[4 q\u{1b}[1;1H"),
        ("bar", "[6 q\u{1b}[6;5H"), ("hide", "[?25l"), ("new page", "[0m"), ("new texture", "[0m"),
        ("scroll", "[8;1H\n"), ("erase all", "[2J"),
    ]
}
