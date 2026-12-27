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

    private func encoded(_ type: String, _ texels: [UInt8] = texels, space: CFString = CGColorSpace.sRGB) throws -> Data {
        let provider = try #require(CGDataProvider(data: Data(texels) as CFData))
        let space = try #require(CGColorSpace(name: space))
        let image = try #require(CGImage(
            width: 6, height: 4, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 24, space: space,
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

    private func frame() -> FrameModel {
        let row = RowModel(id: [1], revision: 1, cells: (0..<8).map { _ in
            CellModel(text: "", foreground: nil, background: nil, flags: 0, wide: 0)
        })
        return FrameModel(cols: 8, rows: 1, cellWidth: 8, cellHeight: 40, background: RGB(10, 20, 30),
                          foreground: RGB(40, 50, 60), cursorColor: nil, lines: [row], cursor: nil, images: [],
                          dirty: "full", rowsRebuilt: 0, rowsReused: 0, held: false)
    }

    /// The cells cover the canvas, transparent but for one opaque and one half red pixel.
    private func draw(_ effects: PaneEffects, _ queue: any MTLCommandQueue) throws -> [UInt8] {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 64, height: 40, mipmapped: false)
        descriptor.storageMode = .shared
        let cells = try #require(queue.device.makeTexture(descriptor: descriptor))
        let copy = try #require(queue.device.makeTexture(descriptor: descriptor))
        var bytes = [UInt8](repeating: 0, count: 64 * 40 * 4)
        bytes.replaceSubrange(0..<8, with: [255, 0, 0, 255, 128, 0, 0, 128])
        cells.replace(region: MTLRegionMake2D(0, 0, 64, 40), mipmapLevel: 0, withBytes: bytes, bytesPerRow: 256)
        let commands = try #require(queue.makeCommandBuffer())
        let result = try effects.draw(frame(), cursor: nil, cells: cells, on: .init(width: 64, height: 40, x: 0, y: 0),
                                      commands: commands, now: 1)
        let blit = try #require(commands.makeBlitCommandEncoder())
        blit.copy(from: result, to: copy)
        blit.endEncoding()
        commands.commit()
        commands.waitUntilCompleted()
        #expect(commands.status == .completed)
        copy.getBytes(&bytes, bytesPerRow: 256, from: MTLRegionMake2D(0, 0, 64, 40), mipmapLevel: 0)
        return bytes
    }

    private func sheet() throws -> [UInt8] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Effects/background-image.png")
        let source = try #require(CGImageSourceCreateWithURL(url as CFURL, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        try #require(image.width == 576 && image.height == 360 && image.alphaInfo == .last && image.bytesPerRow == 2304)
        return Array(try #require(image.dataProvider?.data) as Data)
    }

    @Test func fitPositionRepeatAndOpacityMatchTheEngine() async throws {
        let sheet = try sheet()
        let queue = try #require(MTLCreateSystemDefaultDevice()?.makeCommandQueue())
        let image = try await BackgroundImage.load(store(encoded("public.png")))
        let effects = PaneEffects { Issue.record("Image failed: \($0)") }
        func compare(_ row: Int, _ column: Int, _ placement: BackgroundImage.Placement) throws {
            effects.setBackground(placement)
            let pixels = try draw(effects, queue)
            #expect(pixels[0..<4] == [255, 0, 0, 255])
            var worst = 0
            for y in 0..<40 {
                for x in (y == 0 ? 2 : 0)..<64 {
                    for channel in 0..<4 {
                        let expected = sheet[((row * 40 + y) * 576 + column * 64 + x) * 4 + channel]
                        worst = max(worst, abs(Int(pixels[(y * 64 + x) * 4 + channel]) - Int(expected)))
                    }
                }
            }
            #expect(worst <= 1, "\(placement)")
            // Half red over what the engine has there.
            for channel in 0..<4 {
                let under = Double(sheet[(row * 40 * 576 + column * 64 + 1) * 4 + channel])
                let over = [128.0, 0, 0, 128][channel]
                #expect(abs(Double(pixels[4 + channel]) - (over + under * 127 / 255)) <= 1.5)
            }
        }
        for (row, fit) in BackgroundImage.Fit.allCases.enumerated() {
            for (column, position) in BackgroundImage.Position.allCases.enumerated() {
                try compare(row, column, .init(image: image, position: position, fit: fit))
                try compare(row + 4, column, .init(image: image, position: position, fit: fit, repeats: true))
            }
        }
        for (column, opacity) in [Float(0.6), 1.5, 0].enumerated() {
            try compare(8, column, .init(image: image, opacity: opacity))
        }
    }

    @Test func aShaderSeesTheImage() async throws {
        let queue = try #require(MTLCreateSystemDefaultDevice()?.makeCommandQueue())
        let effects = PaneEffects { Issue.record("Image failed: \($0)") }
        effects.setBackground(.init(image: try await BackgroundImage.load(store(encoded("public.png")))))
        let plain = try draw(effects, queue)
        let source = try store(Data("void mainImage(out vec4 c, in vec2 p) { c = 1.0 - texture(iChannel0, p / iResolution.xy); c.a = 1.0; }".utf8))
        effects.setShaders(try await CustomShaders.load([.init(path: source, optional: false)]), animation: .never)
        let inverted = try draw(effects, queue)
        #expect(plain.indices.allSatisfy { $0 % 4 == 3 || inverted[$0] == 255 - plain[$0] })
        effects.setBackground(nil)
        effects.setShaders([], animation: .never)
        #expect(!effects.isActive)
    }
}
