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

extension GlyphDamageTests {
    @Test func physicalBoxRowReadback() throws {
        let device = try #require(MTLCreateSystemDefaultDevice())
        let queue = try #require(device.makeCommandQueue())
        let pass = try GlyphPass(device: device)
        let accent = "a\u{301}\u{301}\u{301}"
        for f in try InkFixture.cases() {
            let w = f.w, h = f.h, width = 8 * w, height = 3 * h
            let atlas = try MetalGlyphAtlas(device: device, raster: .physical(f.font))
            let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: width,
                                                                height: height, mipmapped: false)
            desc.storageMode = .shared
            desc.usage = .renderTarget
            let target = try #require(device.makeTexture(descriptor: desc))
            let mark = try boxNeighborMask(f, accent, width, height)
            // The partial pass must replay the tip and avoid blending the body a second time.
            let overlapsMiddle = mark[(width * h)..<(2 * width * h)].contains { $0 > 0 }
            try #require(overlapsMiddle)
            let hasFringe = mark[(2 * width * h)...].contains { $0 > 0 && $0 < 255 }
            try #require(hasFringe)

            // Leading edges from the pinned light stroke fixtures, independent of the atlas.
            let left: Int, top: Int
            switch (w, h) {
            case (8, 17): (left, top) = (3, 8)
            case (16, 34): (left, top) = (7, 16)
            case (10, 21): (left, top) = (4, 10)
            case (19, 42): (left, top) = (8, 20)
            default: throw VTError.host("Missing box readback fixture")
            }
            let across = left..<(4 * w + left + f.scale)
            let down = top..<(2 * h + top + f.scale)
            let bar = left..<(left + f.scale)
            let rule = top..<(top + f.scale)
            let underline = (h + f.underline)..<(h + f.underline + f.scale)
            var previous: GlyphPresentation?
            for step in 0...2 {
                let joined = step == 1
                let text = ["┌─┬─┐   ", joined ? "├─┼─┤   " : "│ │ │   ", "└─┴─┘ " + accent + " "]
                let lines = text.enumerated().map { row, string in
                    let cells = string.enumerated().map { col, character in
                        let decorated = joined && row == 1 && col < 5
                        return CellModel(text: String(character), foreground: nil,
                                         background: decorated ? RGB(0, 0, 255) : nil,
                                         flags: decorated ? 0x100 : 0, wide: 0,
                                         underlineColor: decorated ? RGB(255, 0, 0) : nil)
                    }
                    return RowModel(id: [UInt64(row)], revision: UInt64(row == 1 ? 2 + step : 1),
                                    cells: cells, selection: nil)
                }
                let frame = FrameModel(cols: 8, rows: 3, cellWidth: w, cellHeight: h, background: RGB(0, 0, 0),
                                       foreground: RGB(255, 255, 255), cursorColor: nil, lines: lines, cursor: nil,
                                       images: [], dirty: step == 0 ? "full" : "partial",
                                       rowsRebuilt: step == 0 ? 3 : 1, rowsReused: step == 0 ? 0 : 2, held: false)
                let commands = try #require(queue.makeCommandBuffer())
                let next = try pass.encode(frame, atlas: atlas, into: target, commands: commands, previous: previous)
                commands.commit()
                commands.waitUntilCompleted()
                try #require(commands.status == .completed)
                #expect(next.layout.rows == (step == 0 ? [0, 1, 2] : [1]))
                previous = next

                let bytes = pixels(target)
                let mismatches = mark.indices.filter { i in
                    let x = i % width, y = i / width
                    let middle = y / h == 1
                    let vertical = down.contains(y) && x < 5 * w && bar.contains(x % (2 * w))
                    let horizontal = across.contains(x) && (!middle || joined) && rule.contains(y % h)
                    var color = RGB(mark[i], mark[i], mark[i])
                    if joined && middle && x < 5 * w {
                        color = underline.contains(y) ? RGB(255, 0, 0) : RGB(0, 0, 255)
                    }
                    if vertical || horizontal { color = RGB(255, 255, 255) }
                    let j = 4 * i
                    return bytes[j] != color.r || bytes[j + 1] != color.g || bytes[j + 2] != color.b || bytes[j + 3] != 255
                }
                #expect(mismatches.count == 0, "\(w)×\(h) step \(step), first pixel indices \(mismatches.prefix(5))")
            }
        }
    }

    private func boxNeighborMask(_ f: InkFixture, _ text: String, _ width: Int, _ height: Int) throws -> [UInt8] {
        var mask = [UInt8](repeating: 0, count: width * height)
        try mask.withUnsafeMutableBytes { raw in
            let space = try #require(CGColorSpace(name: CGColorSpace.linearGray))
            let ctx = try #require(CGContext(data: raw.baseAddress, width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: width, space: space, bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
            ctx.setShouldSmoothFonts(false)
            ctx.setAllowsFontSubpixelPositioning(true)
            ctx.setShouldSubpixelPositionFonts(true)
            ctx.setAllowsFontSubpixelQuantization(false)
            ctx.setShouldSubpixelQuantizeFonts(false)
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.textPosition = CGPoint(x: CGFloat(6 * f.w) + f.inset, y: CGFloat(f.bottom))
            let attrs = [NSAttributedString.Key(kCTFontAttributeName as String): f.font.font]
            CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs)), ctx)
        }
        return mask
    }
}
