import CoreText
import Foundation
import Metal
import Testing
@testable import YenVT

struct PhysicalDoubleUnderlineTests {
    private let black = RGB(0, 0, 0), white = RGB(255, 255, 255)
    private let red = RGB(255, 0, 0), green = RGB(0, 255, 0), blue = RGB(0, 0, 255)

    final class Screen {
        let core: TerminalCore
        let pipeline: RenderPipeline
        let queue: any MTLCommandQueue
        let pass: GlyphPass
        let atlas: MetalGlyphAtlas
        private(set) var target: any MTLTexture
        let margins: Margins
        var previous: GlyphPresentation?

        init(_ font: PhysicalFont, margins: Margins = Margins()) throws {
            self.margins = margins
            try VTLibrary.bootstrap()
            let grid = Geometry(cols: 9, rows: 3, cellWidth: UInt32(font.width), cellHeight: UInt32(font.height))
            core = try TerminalCore(geometry: grid, scrollback: .reference, label: "double-underline")
            try core.applyTheme(PaneTheme(foreground: .init(red: 255, green: 255, blue: 255),
                                          background: .init(red: 0, green: 0, blue: 0),
                                          cursor: .init(red: 0, green: 255, blue: 0), palette: [:]))
            pipeline = try RenderPipeline(core: core, holdTimeout: 1, sink: EventRecorder().sink)
            let device = try #require(MTLCreateSystemDefaultDevice())
            queue = try #require(device.makeCommandQueue())
            pass = try GlyphPass(device: device)
            atlas = try MetalGlyphAtlas(device: device, raster: .physical(font))
            target = try Self.target(device, grid, margins)
        }

        private static func target(_ device: any MTLDevice, _ grid: Geometry, _ margins: Margins) throws -> any MTLTexture {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm,
                width: Int(grid.widthPixels) + margins.left + margins.right,
                height: Int(grid.heightPixels) + margins.top + margins.bottom, mipmapped: false)
            descriptor.storageMode = .shared
            descriptor.usage = .renderTarget
            return try #require(device.makeTexture(descriptor: descriptor))
        }

        /// A new grid size gets a new texture. The pass still holds the presentation of the old one.
        func resize(cols: UInt16) throws {
            var grid = core.geometry
            grid.cols = cols
            try core.resize(grid)
            target = try Self.target(target.device, grid, margins)
        }

        /// The present screen, drawn whole into a texture of its own.
        func fullRedraw() throws -> Bitmap {
            target = try Self.target(target.device, core.geometry, margins)
            previous = nil
            return try readback("")
        }

        func readback(_ output: String) throws -> Bitmap {
            core.write(Array(output.utf8))
            return try readback(pipeline.capture())
        }

        func readback(_ frame: FrameModel) throws -> Bitmap {
            var frame = frame
            frame.margins = margins
            let commands = try #require(queue.makeCommandBuffer())
            let next = try pass.encode(frame, atlas: atlas, into: target, commands: commands, previous: previous)
            commands.commit()
            commands.waitUntilCompleted()
            try #require(commands.status == .completed)
            previous = next
            let w = target.width, h = target.height
            var pixels = [UInt8](repeating: 0, count: w * h * 4)
            target.getBytes(&pixels, bytesPerRow: w * 4, from: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0)
            return Bitmap(width: w, height: h, rgba: pixels)
        }

        func draw(_ output: String, expected: (Int, Int) -> RGB) throws {
            let image = try readback(output)
            let w = image.width, h = image.height
            let mismatches = (0..<(w * h)).filter { i in
                let x = i % w, y = i / w
                return image.pixel(x: x, y: y) != expected(x, y) || image.rgba[4 * i + 3] != 255
            }
            #expect(mismatches.isEmpty, "\(w)×\(h), rows \(previous?.layout.rows ?? []), first pixels \(mismatches.prefix(5))")
        }
    }

    // Ghostty special.zig underline_double, in top-down pixels for the pinned face.
    private func strokes(_ f: InkFixture) throws -> Set<Int> {
        switch (f.points, f.scale) {
        case (13, 1): return [14, 16]
        case (13, 2): return [28, 29, 32, 33]
        case (16, 1): return [17, 19]
        case (16, 2): return [35, 36, 39, 40]
        default: throw VTError.host("Missing double underline fixture")
        }
    }

    @Test func physicalDoubleUnderlinePaintsVTStyles() throws {
        let text = "\u{1b}[?25l\u{1b}[4:2;58:2::255:0:0;9mg\u{1b}[29m \u{1b}[8;48;2;0;0;255mX"
            + "\u{1b}[0;21;38;2;0;255;0m \u{1b}[0;4:2;7m \u{1b}[0;4:2;58:2::255:0:0m\u{3000}\u{1b}[0;4m \u{1b}[24m "
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let rows = try strokes(f)
            let mask = try f.reference(103)
            try screen.draw(text) { x, y in
                guard y < f.h else { return black }
                let ink = rows.contains(y)
                switch x / f.w {
                case 0:
                    if (f.strike..<(f.strike + f.scale)).contains(y) { return white }
                    let a = mask[y * f.w + x]
                    return RGB(ink ? 255 : a, a, a)
                case 1, 5, 6: return ink ? red : black
                case 2: return blue
                case 3: return ink ? green : black
                case 4: return ink ? black : white
                case 7: return (f.underline..<(f.underline + f.scale)).contains(y) ? white : black
                default: return black
                }
            }
        }
    }

    @Test func physicalDoubleUnderlineStaysBehindFallbackInk() throws {
        for f in try InkFixture.cases() {
            let rows = try strokes(f)
            for text in ["한", "🙂"] {
                let units = Array(text.utf16)
                var glyphs = [CGGlyph](repeating: 0, count: units.count)
                try #require(!CTFontGetGlyphsForCharacters(f.font.font, units, &glyphs, units.count))
                let screen = try Screen(f.font)
                let plain = try screen.readback("\u{1b}[?25l" + text)
                let ink = (0..<(2 * f.w * f.h)).map { plain.pixel(x: $0 % (2 * f.w), y: $0 / (2 * f.w)) }
                try #require(ink.contains { $0 != black })
                #expect(ink.contains { $0.r != $0.b } == (text == "🙂"))
                // The lead stroke is a backdrop. The spacer stroke covers the fallback glyph.
                let filled = try screen.readback("\r\u{1b}[48;2;255;0;0m" + text)
                try screen.draw("\r\u{1b}[0;4:2;58:2::255:0:0m" + text) { x, y in
                    guard rows.contains(y), x < 2 * f.w else { return plain.pixel(x: x, y: y) }
                    return x < f.w ? filled.pixel(x: x, y: y) : red
                }
            }
        }
    }

    @Test func physicalDoubleUnderlineTracksWideTailCursor() throws {
        for f in try InkFixture.cases() {
            let screen = try Screen(f.font)
            let rows = try strokes(f)
            let text = "\u{1b}[1;2H\u{1b}[4:2;58:2::255:0:0m\u{3000}\u{1b}[0m\u{1b}[1;3H"
            try screen.draw(text + "\u{1b}[2 q") { x, y in
                guard y < f.h, (f.w..<(3 * f.w)).contains(x) else { return black }
                return rows.contains(y) ? black : green
            }
            let frame = try #require(screen.previous?.layout.frame)
            try #require(frame.cursor?.x == 2 && frame.lines[0].cells[2].wide == 2)
            try screen.draw("\u{1b}[4 q") { x, y in
                guard (f.w..<(3 * f.w)).contains(x) else { return black }
                if y == f.underline { return green }
                return rows.contains(y) ? red : black
            }
        }
    }

    @Test func physicalDoubleUnderlineReplaysAndErasesPaddedInk() throws {
        let data = try #require(try InkFixture.cases().first).data
        for (points, scale, height, rows) in [(10, 1, 13, [11, 13]), (12, 2, 32, [27, 28, 31, 32])] {
            let font = try PhysicalFont(data: data, points: CGFloat(points), scale: scale)
            try #require(font.height == height)
            let screen = try Screen(font)
            func draw(_ input: String, ink: Bool, bottom: RGB) throws {
                try screen.draw(input) { x, y in
                    guard x < font.width else { return black }
                    if ink && rows.contains(y - height) { return white }
                    return y >= 2 * height ? bottom : black
                }
            }
            // VT dirties both cursor rows even when the cursor is hidden. Move it in a separate frame.
            try draw("\u{1b}[?25l\u{1b}[2;1H", ink: false, bottom: black)
            try draw("\u{1b}[4:2m \u{1b}[0m\r", ink: true, bottom: black)
            #expect(screen.previous?.layout.frame.rowsRebuilt == 1)
            #expect(screen.previous?.layout.rows == [1, 2])
            try draw("\u{1b}[3;1H", ink: true, bottom: black)
            try draw("\u{1b}[48;2;0;0;255m \u{1b}[0m\r", ink: true, bottom: blue)
            #expect(screen.previous?.layout.frame.rowsRebuilt == 1)
            #expect(screen.previous?.layout.rows == [2])
            try draw("\u{1b}[2;1H", ink: true, bottom: blue)
            try draw(" \r", ink: false, bottom: blue)
            #expect(screen.previous?.layout.frame.rowsRebuilt == 1)
            #expect(screen.previous?.layout.rows == [1, 2])
            try draw("\u{1b}[4:2m \u{1b}[0m\r", ink: true, bottom: blue)
            try draw("\u{1b}[4:2;8;9mX\u{1b}[0m\r", ink: false, bottom: blue)
            #expect(screen.previous?.layout.frame.rowsRebuilt == 1)
            #expect(screen.previous?.layout.rows == [1, 2])
        }
    }

    @Test func physicalDoubleUnderlineResetsColorAtViewportEdge() throws {
        let data = try #require(try InkFixture.cases().first).data
        let text = "\u{1b}[?25l\u{1b}[3;6H\u{1b}[4:2;38;2;47;183;91;58:2::203:37:124m \u{1b}[59m "
            + "\u{1b}[8;9;48;2;0;0;255mX\u{1b}[28;29;49m "
        for (points, scale, w, h, visible) in [(10, 1, 6, 13, [11]), (12, 2, 14, 32, [27, 28, 31])] {
            let font = try PhysicalFont(data: data, points: CGFloat(points), scale: scale)
            try #require(font.width == w && font.height == h)
            try Screen(font).draw(text) { x, y in
                guard y >= 2 * h else { return black }
                if x / w == 7 { return blue }
                guard visible.contains(y - 2 * h) else { return black }
                switch x / w {
                case 5: return RGB(203, 37, 124)
                case 6, 8: return RGB(47, 183, 91)
                default: return black
                }
            }
        }
    }

    @Test func physicalDoubleUnderlineClampsToSpriteCanvas() throws {
        let data = try #require(try InkFixture.cases().first).data
        let cases = [(2.5, 1, 3, [0, 2]), (1.75, 1, 2, [0, 1]), (1.25, 2, 3, [0, 2]), (0.875, 2, 2, [0, 1])]
        for (points, scale, height, rows) in cases {
            let font = try PhysicalFont(data: data, points: points, scale: scale)
            try #require(font.height == height && font.underline.lowerBound == height - 1)
            let screen = try Screen(font)
            try screen.draw("\u{1b}[?25l\u{1b}[4:2m ") { x, y in
                x < font.width && rows.contains(y) ? white : black
            }
            // On a clamped canvas the underline cursor and the lower stroke share a pixel row.
            try screen.draw("\r\u{1b}[4 q\u{1b}[?25h") { x, y in
                guard x < font.width, rows.contains(y) else { return black }
                return y == height - 1 ? green : white
            }
            try screen.draw("\u{1b}[?25l") { x, y in
                x < font.width && rows.contains(y) ? white : black
            }
        }
    }

    @Test func physicalDoubleUnderlineKeepsUnsupportedDecorationsOut() throws {
        for f in try InkFixture.cases() {
            let page = try f.page()
            let points = try GlyphPage(font: .systemMonospaced, scale: f.scale)
            var frame = f.frame()
            for flags: UInt16 in [0x600, 0x700, 0x800, 0x604, 0x704, 0x804, 0x888] {
                frame.lines[0].cells[0].flags = flags
                #expect(throws: VTError.host("Unsupported decoration")) { try page.layout(frame, previous: nil) }
            }
            for flags: UInt16 in [0x100, 0x200, 0x300, 0x400, 0x500, 0x600, 0x700] {
                frame.lines[0].cells[0].flags = flags
                #expect(throws: VTError.host("Unsupported decoration")) { try points.layout(frame, previous: nil) }
            }
        }
    }
}
