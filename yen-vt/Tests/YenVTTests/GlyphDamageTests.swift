import CoreText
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
                    background: RGB(18, 32, 55), foreground: RGB(206, 117, 49), cursorColor: label == "adjacent block" ? RGB(255, 0, 0) : nil,
                    lines: snapshot.lines, cursor: snapshot.cursor, images: [], dirty: snapshot.dirty,
                    rowsRebuilt: snapshot.rowsRebuilt, rowsReused: snapshot.rowsReused, held: false)
                if label == "select" { frame.lines[3].selection = 3...14 }
                frame.focused = label != "unfocused" && label != "empty hollow"
                frame.cursorBlinkOn = label != "blink"
                let reference = try render(
                    frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false),
                    scale: CGFloat(scale))
                try verifyCursorAndInk(label, frame, reference, scale)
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

    @Test func fullPageRebuildsVisibleGlyphs() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let queue = try #require(device.makeCommandQueue())
        let pass = try GlyphPass(device: device)
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), cols: 32, rows: 4)
        defer { pane.close() }
        for scale in [1, 2] {
            try verifyRecovery(pane, pass: pass, device: device, queue: queue, scale: scale)
        }
    }

    private func verifyRecovery(
        _ pane: Pane, pass: GlyphPass, device: any MTLDevice, queue: any MTLCommandQueue, scale: Int
    ) throws {
        let atlas = try MetalGlyphAtlas(device: device, font: .systemMonospaced, scale: scale, side: 32 * scale, maximum: 32 * scale)
        let f = try pane.capture()
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm, width: f.cols * f.cellWidth * scale, height: f.rows * f.cellHeight * scale, mipmapped: false)
        desc.storageMode = .shared
        desc.usage = .renderTarget
        let target = try #require(device.makeTexture(descriptor: desc))
        var previous: GlyphPresentation?
        var replacements = 0
        pane.writeOutput("\u{1b}[?25l\u{1b}[2J\u{1b}[3;1HX\u{1b}[4;2H🙂")
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" {
            pane.writeOutput("\u{1b}[H\(letter)")
            let frame = try pane.capture()
            let old = atlas.page
            let commands = try #require(queue.makeCommandBuffer())
            let next = try pass.encode(frame, atlas: atlas, into: target, commands: commands, previous: previous)
            commands.commit()
            commands.waitUntilCompleted()
            try #require(commands.status == .completed)
            if old !== atlas.page {
                replacements += 1
                #expect(next.layout.rows.count == frame.rows)
                #expect(atlas.page.tileCount == (letter == "X" ? 2 : 3))
            }
            let reference = try render(
                frame, images: [:], drawer: CoreGraphicsDrawer(font: .systemMonospaced, caching: false), scale: CGFloat(scale))
            #expect(pixels(target).elementsEqual(reference.rgba), "Visible glyphs changed at \(letter)")
            previous = next
        }
        #expect(replacements > 1)
        let last = atlas.page
        pane.writeOutput("\u{1b}[HABCDEFGHIJKLMNOPQRSTUVWXYZ")
        let tooLarge = try pane.capture()
        let commands = try #require(queue.makeCommandBuffer())
        #expect(throws: GlyphPage.Full.self) {
            _ = try pass.encode(tooLarge, atlas: atlas, into: target, commands: commands, previous: previous)
        }
        #expect(atlas.page === last)
    }

    private func verifyCursorAndInk(_ label: String, _ frame: FrameModel, _ bitmap: Bitmap, _ scale: Int) throws {
        let w = frame.cellWidth * scale
        let h = frame.cellHeight * scale
        let x = 2 * w
        switch label {
        case "wide lead", "wide tail":
            let cursor = try #require(frame.cursor)
            #expect(cursor.x == (label == "wide lead" ? 2 : 3))
            let top = (0..<bitmap.width).filter { bitmap.pixel(x: $0, y: h) != frame.background }
            #expect(top == Array(x..<(x + 2 * w)))
        case "blank bar", "blank underline", "empty hollow":
            let ink = (0..<bitmap.height).flatMap { y in
                (0..<bitmap.width).compactMap { col in
                    bitmap.pixel(x: col, y: y) == frame.background ? nil : y * bitmap.width + col
                }
            }
            if label == "blank bar" {
                #expect(ink == (h..<(2 * h)).map { $0 * bitmap.width + x - 1 })
            } else if label == "blank underline" {
                let font = FontSpec.systemMonospaced.font(bold: false, italic: false)
                let baseline = CGFloat(2 * h) - CTFontGetDescent(font) * CGFloat(scale)
                let y = Int((baseline - CTFontGetUnderlinePosition(font) * CGFloat(scale)).rounded())
                #expect(ink == (x..<(x + w)).map { y * bitmap.width + $0 })
            } else {
                #expect(ink.count == 2 * (w + h) - 4)
            }
        case "adjacent background", "adjacent block":
            let crossing = (h..<(2 * h)).contains { y in
                (x..<(x + w)).contains { bitmap.pixel(x: $0, y: y).g > 0 }
            }
            #expect(crossing)
        default: break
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
        ("wide lead", "[2J\u{1b}[2;3H金\u{1b}[2;3H\u{1b}[?25h\u{1b}[2 q"), ("wide tail", "[2;4H"),
        ("blank bar", "[2J\u{1b}[2;3H\u{1b}[6 q"), ("blank underline", "[4 q"), ("empty hollow", "[2 q"),
        ("adjacent background", "[?25l\u{1b}[2;2H\u{1b}[3;38;2;0;255;0;48;2;255;0;0mW \u{1b}[0m"),
        ("adjacent block", "[2;3H\u{1b}[?25h"), ("clear cursor", "[?25l"),
        ("scroll", "[8;1H\n"), ("erase all", "[2J"),
    ]
}
