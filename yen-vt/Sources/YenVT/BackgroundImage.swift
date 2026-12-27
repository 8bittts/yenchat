import Accelerate
import Foundation
import ImageIO
import Metal

/// The picture of `background-image`. Every pane that shows it uses the same texture.
/// Nothing writes the texture after `load`, so the threads can share it.
final class BackgroundImage: @unchecked Sendable, Equatable {
    typealias Position = ConfigurationValues.BackgroundImagePosition
    typealias Fit = ConfigurationValues.BackgroundImageFit

    struct Placement: Sendable, Equatable {
        let image: BackgroundImage
        var opacity: Float = 1
        var position = Position.center
        var fit = Fit.contain
        var repeats = false
    }

    let texture: any MTLTexture

    static func == (lhs: BackgroundImage, rhs: BackgroundImage) -> Bool { lhs === rhs }

    private init(texture: any MTLTexture) { self.texture = texture }

    static func load(_ path: [UInt8]) async throws -> BackgroundImage {
        try await withCheckedThrowingContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(with: Result { try read(path) }) }
        }
    }

    private static func read(_ path: [UInt8]) throws -> BackgroundImage {
        let name = String(decoding: path, as: UTF8.self)
        func failure(_ reason: String) -> VTError { .host("background-image \(name): \(reason)") }
        let data: Data
        do {
            data = try UserFile.read(path, limit: Int(UInt32.max), named: "4 GiB")
        } catch {
            throw failure(error.reason)
        }
        guard isSupported(data, name) else { throw failure("neither PNG nor JPEG") }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw failure("cannot be decoded") }
        guard let device = MTLCreateSystemDefaultDevice() else { throw failure("no Metal device") }
        // Metal ends the process for a larger texture.
        guard max(image.width, image.height) <= 16384 else { throw failure("larger than 16384 pixels") }
        return BackgroundImage(texture: try upload(image, to: device) ?? { throw failure("cannot be decoded") }())
    }

    /// The content decides, and the name only when the content is unknown (src/file_type.zig).
    private static func isSupported(_ data: Data, _ name: String) -> Bool {
        let head = Array(data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return true }
        if head.starts(with: [0xFF, 0xD8, 0xFF]), head.count > 3, [0xDB, 0xE0, 0xE1, 0xEE].contains(head[3]) { return true }
        let others = ["GIF87a", "GIF89a", "BM", "qoif", "RIFF"]
        if others.contains(where: { head.starts(with: $0.utf8) }) { return false }
        return ["png", "jpg", "jpeg", "jfif"].contains((name as NSString).pathExtension.lowercased())
    }

    /// The engine ignores a color profile, so the values of an RGB picture stay as they are.
    private static func upload(_ image: CGImage, to device: any MTLDevice) throws -> (any MTLTexture)? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let format = vImage_CGImageFormat(bitsPerComponent: 8, bitsPerPixel: 32, colorSpace: space,
                                                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)) else { return nil }
        let plain = image.colorSpace?.model == .rgb ? image.copy(colorSpace: space) ?? image : image
        let pixels = try vImage_Buffer(cgImage: plain, format: format)
        defer { pixels.free() }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm_srgb, width: image.width,
                                                                  height: image.height, mipmapped: false)
        descriptor.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        texture.replace(region: MTLRegionMake2D(0, 0, image.width, image.height), mipmapLevel: 0,
                        withBytes: pixels.data, bytesPerRow: pixels.rowBytes)
        return texture
    }
}

extension BackgroundImage.Placement {
    /// The numbers of the image shader. They follow bg_image_vertex in the engine's shaders.metal.
    struct Uniforms {
        var offset = SIMD2<Float>.zero, scale = SIMD2<Float>.one
        var opacity: Float = 0
        var repeats: UInt32 = 0
    }

    func uniforms(on target: any MTLTexture) -> Uniforms {
        let screen = SIMD2(Float(target.width), Float(target.height))
        let size = SIMD2(Float(image.texture.width), Float(image.texture.height))
        let ratio = screen / size
        let shown = switch fit {
        case .contain: size * ratio.min()
        case .cover: size * ratio.max()
        case .stretch: screen
        case .none: size
        }
        let place: SIMD2<Float> = switch position {
        case .topLeft: [0, 0]
        case .topCenter: [0.5, 0]
        case .topRight: [1, 0]
        case .centerLeft: [0, 0.5]
        case .center, .centerCenter: [0.5, 0.5]
        case .centerRight: [1, 0.5]
        case .bottomLeft: [0, 1]
        case .bottomCenter: [0.5, 1]
        case .bottomRight: [1, 1]
        }
        return Uniforms(offset: (screen - shown) * place, scale: size / shown, opacity: opacity, repeats: repeats ? 1 : 0)
    }
}
