import Foundation
import Metal
import Testing
@testable import YenVT

@Suite("VT colored glyph pass")
struct GlyphPassTests {
    // Release the Metal objects before the next test forks a PTY under ThreadSanitizer.
    @Test func trueColorScreenSharesOneMask() throws {
        try autoreleasepool(invoking: drawTrueColorScreen)
    }

    private func drawTrueColorScreen() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let pass = try GlyphPass(device: device)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 120, rows: 40)
        defer { pane.close() }
        pane.writeOutput("\u{1b}[?25l")
        let f = try pane.capture()
        var lines = f.lines
        for row in lines.indices {
            for col in lines[row].cells.indices {
                let index = row * f.cols + col
                lines[row].cells[col].text = "W"
                lines[row].cells[col].foreground = RGB(UInt8(index >> 8), UInt8(index & 255), 127)
            }
        }
        let frame = FrameModel(cols: f.cols, rows: f.rows, cellWidth: f.cellWidth, cellHeight: f.cellHeight,
            background: f.background, foreground: f.foreground, cursorColor: nil, lines: lines, cursor: nil, images: [],
            dirty: "full", rowsRebuilt: f.rows, rowsReused: 0, held: false)
        let atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: 2)
        let queue = try #require(device.makeCommandQueue())
        let reference = try pane.draw(frame, scale: 2)
        let actual = try readback(frame, pass: pass, atlas: atlas, queue: queue)
        #expect(actual.elementsEqual(reference.rgba))
        #expect(atlas.masks.width == 1024)
        #expect(atlas.page.tileCount == 1)
    }

    @Test func adjacentGlyphsMatchCoreGraphics() throws {
        try autoreleasepool(invoking: compareAdjacentGlyphs)
    }

    private func compareAdjacentGlyphs() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let queue = try #require(device.makeCommandQueue())
        let pass = try GlyphPass(device: device)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 24, rows: 8)
        defer { pane.close() }
        for scale in [1, 2] {
            let atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: scale)
            for (fg, bg) in [(RGB(206,117,49), RGB(18,32,55)), (RGB(41,82,126), RGB(254,251,222))] {
                for style in ["0", "0;1", "0;3", "0;1;3"] {
                    pane.writeOutput("\u{1b}[?25l\u{1b}[2J\u{1b}[3;4H\u{1b}[\(style)m███ WWW g⎯g A🙂B")
                    pane.writeOutput("\u{1b}[5;1Ha\u{301}\u{301}\u{301}█ 한글 ╬╬ 🧑🏽‍💻 ff")
                    let f = try pane.capture()
                    let frame = FrameModel(cols: f.cols, rows: f.rows, cellWidth: f.cellWidth, cellHeight: f.cellHeight,
                        background: bg, foreground: fg, cursorColor: nil, lines: f.lines, cursor: nil, images: [],
                        dirty: "full", rowsRebuilt: f.rows, rowsReused: 0, held: false)
                    let reference = try pane.draw(frame, scale: CGFloat(scale))
                    let bytes = try readback(frame, pass: pass, atlas: atlas, queue: queue)
                    let differences = bytes.indices.filter { bytes[$0] != reference.rgba[$0] }
                    #expect(differences.count == 0, "Scale \(scale) style \(style) foreground \(fg) first \(differences.prefix(5))")
                }
            }
        }
    }

    private func readback(_ frame: FrameModel, pass: GlyphPass, atlas: MetalGlyphAtlas,
                          queue: any MTLCommandQueue) throws -> [UInt8] {
        let device = queue.device
        let width = frame.cols * frame.cellWidth * atlas.page.scale
        let height = frame.rows * frame.cellHeight * atlas.page.scale
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
            width: width, height: height, mipmapped: false)
        descriptor.usage = .renderTarget
        descriptor.storageMode = .shared
        let texture = try #require(device.makeTexture(descriptor: descriptor))
        let commands = try #require(queue.makeCommandBuffer())
        try pass.encode(frame, atlas: atlas, into: texture, commands: commands)
        commands.commit()
        commands.waitUntilCompleted()
        try #require(commands.status == .completed)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        bytes.withUnsafeMutableBytes { raw in
            texture.getBytes(raw.baseAddress!, bytesPerRow: width * 4,
                from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
        }
        return bytes
    }
}
