// The last step of engine-shaders.sh: draws the shaders that Ghostty translated with the uniforms that it filled.
// Rows: the 2 shaders, then the same with linear blending; columns: the steps of engine-shaders.zig.
// The bytes are premultiplied.
import CoreGraphics
import Foundation
import ImageIO
import Metal

let (width, height, steps) = (64, 40, 6)
let source = URL(fileURLWithPath: CommandLine.arguments[1]), folder = URL(fileURLWithPath: CommandLine.arguments[2])
let uniforms = try (0..<steps).map { try Data(contentsOf: source.appendingPathComponent("uniforms-\($0)")) }
let device = MTLCreateSystemDefaultDevice()!
let queue = device.makeCommandQueue()!
let vertex = """
#include <metal_stdlib>
using namespace metal;
vertex float4 whole(uint id [[vertex_id]]) { return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f); }
"""
let screen = MTLSamplerDescriptor()
screen.minFilter = .linear
screen.magFilter = .linear
let sampler = device.makeSamplerState(descriptor: screen)!

func texture(_ format: MTLPixelFormat) -> any MTLTexture {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
    descriptor.usage = [.renderTarget, .shaderRead]
    descriptor.storageMode = .shared
    return device.makeTexture(descriptor: descriptor)!
}

var sheet = [UInt8](repeating: 0, count: steps * width * 4 * height * 4)
for row in 0..<4 {
    // Metal.zig gives each texture of a frame an sRGB format when the blending is linear.
    let format: MTLPixelFormat = row < 2 ? .rgba8Unorm : .rgba8Unorm_srgb
    let text = try String(contentsOf: source.appendingPathComponent(["shader-time.metal", "shader-cursor.metal"][row % 2]), encoding: .utf8)
    let pipeline = MTLRenderPipelineDescriptor()
    pipeline.vertexFunction = try device.makeLibrary(source: vertex, options: nil).makeFunction(name: "whole")
    pipeline.fragmentFunction = try device.makeLibrary(source: text, options: nil).makeFunction(name: "main0")
    pipeline.colorAttachments[0].pixelFormat = format
    let state = try device.makeRenderPipelineState(descriptor: pipeline)
    let (terminal, target) = (texture(format), texture(format))
    let cells: [UInt8] = (0..<height).flatMap { y in (0..<width).flatMap { x in [UInt8(x * 4), UInt8(y * 6), 200, 255] } }
    terminal.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: cells, bytesPerRow: width * 4)
    for (column, bytes) in uniforms.enumerated() {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        let commands = queue.makeCommandBuffer()!
        let encoder = commands.makeRenderCommandEncoder(descriptor: pass)!
        encoder.setRenderPipelineState(state)
        let buffer = bytes.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared)! }
        encoder.setFragmentBuffer(buffer, offset: 0, index: 1)
        encoder.setFragmentTexture(terminal, index: 0)
        encoder.setFragmentSamplerState(sampler, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        commands.commit()
        commands.waitUntilCompleted()
        precondition(commands.status == .completed)
        sheet.withUnsafeMutableBytes {
            target.getBytes($0.baseAddress! + (row * height * steps + column) * width * 4, bytesPerRow: steps * width * 4,
                            from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
        }
    }
}

let data = CGDataProvider(data: Data(sheet) as CFData)!
let image = CGImage(width: steps * width, height: 4 * height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: steps * width * 4,
                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                    provider: data, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
let png = folder.appendingPathComponent("custom-shader.png") as CFURL
let file = CGImageDestinationCreateWithURL(png, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(file, image, nil)
precondition(CGImageDestinationFinalize(file))
// `iTime` of each step, 12 bytes into the uniforms (shadertoy.zig, Uniforms).
let times = uniforms.map { $0.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 12, as: Float.self) } }
try JSONEncoder().encode(times).write(to: folder.appendingPathComponent("custom-shader.json"))
print("Drew 24 pictures at", times)
