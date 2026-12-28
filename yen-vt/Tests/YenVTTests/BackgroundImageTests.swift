import CoreText
import Foundation
import ImageIO
import Metal
import Synchronization
import Testing
@testable import YenVT

/// File rules: src/renderer/generic.zig prepBackgroundImage and src/file_type.zig.
/// Pixels: Tests/Effects/background-image.png, drawn by the engine's own shader.
struct BackgroundImageTests {
    private static let texels: [UInt8] = (0..<24).flatMap { i -> [UInt8] in
        let alpha: UInt8 = i == 8 ? 128 : i == 15 ? 0 : 255
        return [UInt8(i * 10), UInt8(255 - i * 9), UInt8(i % 6 * 50), alpha]
    }

    private func encoded(_ type: String, _ texels: [UInt8] = texels, width: Int = 6,
                         space: CFString = CGColorSpace.sRGB) throws -> Data {
        let provider = try #require(CGDataProvider(data: Data(texels) as CFData))
        let space = try #require(CGColorSpace(name: space))
        let image = try #require(CGImage(
            width: width, height: texels.count / width / 4, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: width * 4, space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue), provider: provider, decode: nil,
            shouldInterpolate: false, intent: .defaultIntent))
        let data = NSMutableData()
        let file = try #require(CGImageDestinationCreateWithData(data, type as CFString, 1, nil))
        CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: 1] as CFDictionary)
        try #require(CGImageDestinationFinalize(file))
        return data as Data
    }

    private func store(_ data: Data, _ ending: String = "") throws -> [UInt8] {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let path = root + "/image-\(UUID().uuidString)\(ending)"
        try data.write(to: URL(fileURLWithPath: path))
        return Array(path.utf8)
    }

    private func texels(_ image: BackgroundImage) -> [UInt8] {
        let texture = image.texture
        var bytes = [UInt8](repeating: 0, count: texture.width * texture.height * 4)
        texture.getBytes(&bytes, bytesPerRow: texture.width * 4,
                         from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0)
        return bytes
    }

    @Test func aPNGKeepsItsValues() async throws {
        for (space, ending) in [(CGColorSpace.sRGB, ".png"), (CGColorSpace.displayP3, ".jpg"), (CGColorSpace.sRGB, "")] {
            let image = try await BackgroundImage.load(store(encoded("public.png", space: space), ending))
            #expect(image.texture.width == 6 && image.texture.height == 4)
            let bytes = texels(image)
            #expect(stride(from: 0, to: 96, by: 4).allSatisfy {
                Self.texels[$0 + 3] == bytes[$0 + 3] && (bytes[$0 + 3] == 0 || Self.texels[$0..<$0 + 3] == bytes[$0..<$0 + 3])
            })
        }
    }

    @Test func aJPEGIsOpaque() async throws {
        let flat = (0..<24).flatMap { _ -> [UInt8] in [200, 100, 50, 255] }
        let bytes = texels(try await BackgroundImage.load(store(encoded("public.jpeg", flat), ".png")))
        #expect(stride(from: 0, to: 96, by: 4).allSatisfy {
            abs(Int(bytes[$0]) - 200) < 4 && abs(Int(bytes[$0 + 1]) - 100) < 4 && abs(Int(bytes[$0 + 2]) - 50) < 4
                && bytes[$0 + 3] == 255
        })
    }

    @Test func aBadFileSaysWhy() async throws {
        let png = try encoded("public.png")
        let cases: [([UInt8], String)] = [
            (try store(png.prefix(png.count / 2), ".png"), "cannot be decoded"),
            (try store(Data("no image".utf8), ".PNG"), "cannot be decoded"),
            (try store(Data("no image".utf8), ".txt"), "neither PNG nor JPEG"),
            (try store(Data(), ""), "neither PNG nor JPEG"),
            (try store(encoded("com.compuserve.gif"), ".png"), "neither PNG nor JPEG"),
            (Array("/nowhere/image.png".utf8), "No such file or directory"),
            (Array("/usr".utf8), "Is a directory"),
        ]
        for (path, reason) in cases {
            let error = await #expect(throws: VTError.self) { _ = try await BackgroundImage.load(path) }
            #expect(error == .host("background-image \(String(decoding: path, as: UTF8.self)): \(reason)"))
        }
    }

    private func accepts(_ data: Data) async throws -> Bool {
        let path = try store(data)
        do {
            _ = try await BackgroundImage.load(path)
            return true
        } catch {
            #expect(error as? VTError == .host("background-image \(String(decoding: path, as: UTF8.self)): cannot be decoded"))
            return false
        }
    }

    /// Each answer is that of the engine's decoder, wuffs 0.4, for the same change.
    @Test func aDamagedPictureIsRefused() async throws {
        var noise: [UInt8] = []
        for i in 0..<64 * 64 { noise += [UInt8(i * 7 & 255), UInt8(i * i >> 3 & 255), UInt8(i >> 4), 255] }
        let png = try encoded("public.png", noise, width: 64), jpeg = try encoded("public.jpeg", noise, width: 64)
        let start = try #require(png.range(of: Data("IDAT".utf8))).lowerBound - 4, end = png.count - 12
        func flipped(_ at: Int) -> Data {
            var data = png
            data[at] ^= 0x10
            return data
        }
        let more = Data([1, 2, 3]), badText = Data([0, 0, 0, 1, 0x74, 0x45, 0x58, 0x74, 65, 0, 0, 0, 0])
        let whole: [(String, Data)] = [
            ("whole", png), ("no end", png.prefix(end)), ("end cut", png.prefix(end + 6)), ("more after the end", png + more),
            ("bad text", png.prefix(start) + badText + png.suffix(from: start)),
            ("whole JPEG", jpeg), ("more after a JPEG", jpeg + more),
        ]
        for (note, data) in whole { #expect(try await accepts(data), "\(note)") }
        let damaged: [(String, Data)] = [
            ("pixels", flipped((start + end) / 2)), ("checksum", flipped(end - 1)), ("size", flipped(19)),
            ("cut checksum", png.prefix(end - 1)), ("no checksum", png.prefix(end - 4)),
            ("cut pixels", png.prefix((start + end) / 2)), ("no pixels", png.prefix(start) + png.suffix(12)),
            ("cut JPEG", jpeg.prefix(jpeg.count * 3 / 4)),
        ]
        for (note, data) in damaged { #expect(try await !accepts(data), "\(note)") }
    }

    /// 64 by 40 pixels with 3 cells in the middle: one default, one red, and one with the default color by choice.
    private struct Canvas {
        let font: PhysicalFont, pass: GlyphPass, atlas: MetalGlyphAtlas
        let queue: any MTLCommandQueue, target: any MTLTexture
        var previous: GlyphPresentation?
        let paper = RGB(10, 20, 30)
        var frame: FrameModel

        init() throws {
            let fixtures = try InkFixture.cases()
            font = try #require(fixtures.first).font
            let device = try #require(MTLCreateSystemDefaultDevice())
            queue = try #require(device.makeCommandQueue())
            pass = try GlyphPass(device: device)
            atlas = try MetalGlyphAtlas(device: device, raster: .physical(font))
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 64, height: 40, mipmapped: false)
            descriptor.storageMode = .shared
            descriptor.usage = [.renderTarget, .shaderRead]
            target = try #require(device.makeTexture(descriptor: descriptor))
            let cells = [nil, RGB(255, 0, 0), paper].map {
                CellModel(text: "", foreground: nil, background: $0, flags: 0, wide: 0)
            }
            frame = FrameModel(cols: 3, rows: 1, cellWidth: font.width, cellHeight: font.height, background: paper,
                               foreground: RGB(40, 50, 60), cursorColor: nil,
                               lines: [RowModel(id: [1], revision: 1, cells: cells)], cursor: nil, images: [],
                               dirty: "full", rowsRebuilt: 0, rowsReused: 0, held: false)
            let spare = (x: 64 - 3 * font.width, y: 40 - font.height)
            try #require(spare.x > 8 && spare.y > 8)
            frame.margins = Margins(left: 5, top: 3, right: spare.x - 5, bottom: spare.y - 3)
        }

        /// The color of a cell at a pixel. Nil is the backdrop.
        func cell(_ x: Int, _ y: Int) -> [UInt8]? {
            guard (3..<3 + font.height).contains(y), x >= 5 + font.width, x < 5 + 3 * font.width else { return nil }
            return x < 5 + 2 * font.width ? [255, 0, 0, 255] : [10, 20, 30, 255]
        }

        mutating func draw(_ effects: PaneEffects? = nil) throws -> [UInt8] {
            let commands = try #require(queue.makeCommandBuffer())
            previous = try pass.encode(frame, atlas: atlas, into: target, commands: commands, previous: previous)
            var targets: PaneEffects.Targets?
            let shown = try effects?.draw(frame, cursor: nil, cells: target, targets: &targets, commands: commands, now: 1) ?? target
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 64, height: 40, mipmapped: false)
            descriptor.storageMode = .shared
            let copy = try #require(queue.device.makeTexture(descriptor: descriptor))
            let blit = try #require(commands.makeBlitCommandEncoder())
            blit.copy(from: shown, to: copy)
            blit.endEncoding()
            commands.commit()
            commands.waitUntilCompleted()
            #expect(commands.status == .completed)
            var bytes = [UInt8](repeating: 0, count: 64 * 40 * 4)
            copy.getBytes(&bytes, bytesPerRow: 256, from: MTLRegionMake2D(0, 0, 64, 40), mipmapLevel: 0)
            return bytes
        }
    }

    private func sheet() throws -> [UInt8] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Effects/background-image.png")
        let source = try #require(CGImageSourceCreateWithURL(url as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        try #require(image.width == 576 && image.height == 400 && image.alphaInfo == .last && image.bytesPerRow == 2304)
        return Array(try #require(image.dataProvider?.data) as Data)
    }

    private func compare(_ pixels: [UInt8], _ canvas: Canvas, _ sheet: [UInt8], _ row: Int, _ column: Int,
                         _ note: String = "") {
        var worst = 0
        for i in 0..<64 * 40 {
            let (y, x) = i.quotientAndRemainder(dividingBy: 64)
            let cell = canvas.cell(x, y)
            for channel in 0..<4 {
                let expected = cell?[channel] ?? sheet[((row * 40 + y) * 576 + column * 64 + x) * 4 + channel]
                worst = max(worst, abs(Int(pixels[i * 4 + channel]) - Int(expected)))
            }
        }
        #expect(worst <= 1, "row \(row), column \(column) \(note)")
    }

    @Test func fitPositionRepeatAndOpacityMatchTheEngine() async throws {
        let sheet = try sheet()
        let image = try await BackgroundImage.load(store(encoded("public.png")))
        var canvas = try Canvas()
        for (row, fit) in BackgroundImage.Fit.allCases.enumerated() {
            for (column, position) in BackgroundImage.Position.allCases.dropLast().enumerated() {
                canvas.frame.paint.picture = .init(image: image, position: position, fit: fit)
                compare(try canvas.draw(), canvas, sheet, row, column)
                canvas.frame.paint.picture?.repeats = true
                compare(try canvas.draw(), canvas, sheet, row + 4, column)
            }
        }
        let blends: [(Float, Double)] = [(0.6, 255), (1.5, 255), (0, 255), (1, 128), (0.5, 128), (1.5, 128), (3, 128), (1, 0), (1, 255)]
        for (row, blending) in [(8, PaintSettings.Blending.native), (9, .linear), (9, .corrected)] {
            for (column, (opacity, alpha)) in blends.enumerated() {
                canvas.frame.paint.picture = .init(image: image, opacity: opacity)
                canvas.frame.paint.blending = blending
                canvas.frame.paint.backgroundOpacity = alpha / 255
                compare(try canvas.draw(), canvas, sheet, row, column, "\(blending)")
            }
        }
    }

    @Test func aChangedRowKeepsTheImageUnderIt() async throws {
        let sheet = try sheet()
        let image = try await BackgroundImage.load(store(encoded("public.png")))
        var canvas = try Canvas()
        canvas.frame.paint.picture = .init(image: image)
        let cells = canvas.frame.lines[0].cells
        canvas.frame.lines[0] = RowModel(id: [1], revision: 1, cells: [cells[1], cells[1], cells[2]])
        _ = try canvas.draw()
        canvas.frame.lines[0] = RowModel(id: [1], revision: 2, cells: cells)
        compare(try canvas.draw(), canvas, sheet, 0, 4)
        canvas.frame.paint.picture = nil
        #expect(Array(try canvas.draw()[0..<4]) == [10, 20, 30, 255])
    }

    @Test func aShaderSeesTheImage() async throws {
        let effects = PaneEffects { Issue.record("Image failed: \($0)") }
        var canvas = try Canvas()
        canvas.frame.paint.picture = .init(image: try await BackgroundImage.load(store(encoded("public.png"))))
        let plain = try canvas.draw(effects)
        let source = try store(Data("void mainImage(out vec4 c, in vec2 p) { c = 1.0 - texture(iChannel0, p / iResolution.xy); c.a = 1.0; }".utf8))
        effects.setShaders(try await CustomShaders.load([.init(path: source, optional: false)]), animation: .false)
        _ = try canvas.draw(effects)
        #expect(effects.finishCompiling())
        let inverted = try canvas.draw(effects)
        #expect(plain.indices.allSatisfy { $0 % 4 == 3 || inverted[$0] == 255 - plain[$0] })
    }
}
