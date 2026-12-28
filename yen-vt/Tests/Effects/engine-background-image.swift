// Draws the sheet that BackgroundImageTests compares, with the shader of Ghostty itself:
//   swift engine-background-image.swift <ghostty>/src/renderer/shaders/shaders.metal background-image.png
// Rows 0 to 7: the 4 fits without and with repeat; columns: the 9 positions.
// Row 8: the pairs of image opacity and background alpha in `blends`. Row 9: the same with linear blending.
// The bytes are premultiplied.
import CoreGraphics
import ImageIO
import Metal

let (width, height) = (64, 40)
let blends: [(Float, UInt8)] = [(0.6, 255), (1.5, 255), (0, 255), (1, 128), (0.5, 128), (1.5, 128), (3, 128), (1, 0), (1, 255)]
let texels: [UInt8] = (0..<24).flatMap { i -> [UInt8] in
    let alpha: UInt8 = i == 8 ? 128 : i == 15 ? 0 : 255
    return [UInt8(i * 10), UInt8(255 - i * 9), UInt8(i % 6 * 50), alpha]
}

let device = MTLCreateSystemDefaultDevice()!
let library = try device.makeLibrary(source: String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8), options: nil)
let pipeline = MTLRenderPipelineDescriptor()
pipeline.vertexFunction = library.makeFunction(name: "bg_image_vertex")
pipeline.fragmentFunction = library.makeFunction(name: "bg_image_fragment")
let input = MTLVertexDescriptor()
input.attributes[0].format = .float
input.attributes[1].format = .uchar
input.attributes[1].offset = 4
input.layouts[0].stride = 8
input.layouts[0].stepFunction = .perInstance
pipeline.vertexDescriptor = input
let formats: [MTLPixelFormat] = [.rgba8Unorm, .rgba8Unorm_srgb]
let states = try formats.map {
    pipeline.colorAttachments[0].pixelFormat = $0
    return try device.makeRenderPipelineState(descriptor: pipeline)
}
let queue = device.makeCommandQueue()!

func texture(_ format: MTLPixelFormat, _ width: Int, _ height: Int) -> any MTLTexture {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
    descriptor.usage = [.renderTarget, .shaderRead]
    descriptor.storageMode = .shared
    return device.makeTexture(descriptor: descriptor)!
}
let image = texture(.rgba8Unorm_srgb, 6, 4)
image.replace(region: MTLRegionMake2D(0, 0, 6, 4), mipmapLevel: 0, withBytes: texels, bytesPerRow: 24)
let targets = formats.map { texture($0, width, height) }

func draw(_ info: Int, opacity: Float, alpha: UInt8, linear: Bool = false) -> [UInt8] {
    let target = targets[linear ? 1 : 0]
    // struct Uniforms, 144 bytes: screen_size at 64, bg_color at 128, use_display_p3 at 133,
    // use_linear_blending at 134.
    // Display P3 is on, since that leaves the colors as they are.
    var uniforms = [UInt8](repeating: 0, count: 144)
    uniforms.withUnsafeMutableBytes {
        $0.storeBytes(of: SIMD2(Float(width), Float(height)), toByteOffset: 64, as: SIMD2<Float>.self)
        $0.storeBytes(of: SIMD4(10, 20, 30, alpha), toByteOffset: 128, as: SIMD4<UInt8>.self)
        $0[133] = 1
        $0[134] = linear ? 1 : 0
    }
    var vertex = [UInt8](repeating: 0, count: 8)
    vertex.withUnsafeMutableBytes { $0.storeBytes(of: opacity, as: Float.self); $0[4] = UInt8(info) }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = target
    pass.colorAttachments[0].loadAction = .clear
    let commands = queue.makeCommandBuffer()!
    let encoder = commands.makeRenderCommandEncoder(descriptor: pass)!
    encoder.setRenderPipelineState(states[linear ? 1 : 0])
    encoder.setVertexBytes(vertex, length: 8, index: 0)
    encoder.setVertexBytes(uniforms, length: 144, index: 1)
    encoder.setFragmentBytes(uniforms, length: 144, index: 1)
    encoder.setVertexTexture(image, index: 0)
    encoder.setFragmentTexture(image, index: 0)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
    commands.commit()
    commands.waitUntilCompleted()
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    target.getBytes(&bytes, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
    return bytes
}

var sheet = [UInt8](repeating: 0, count: 9 * width * 10 * height * 4)
for row in 0..<10 {
    for column in 0..<9 {
        let tile = row < 8 ? draw(column | (row % 4) << 4 | (row / 4) << 6, opacity: 1, alpha: 255)
            : draw(4, opacity: blends[column].0, alpha: blends[column].1, linear: row == 9)
        for y in 0..<height {
            let to = ((row * height + y) * 9 + column) * width * 4
            sheet.replaceSubrange(to..<to + width * 4, with: tile[y * width * 4..<(y + 1) * width * 4])
        }
    }
}
let picture = CGImage(width: 9 * width, height: 10 * height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 9 * width * 4,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                      provider: CGDataProvider(data: Data(sheet) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[2]) as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(file, picture, nil)
precondition(CGImageDestinationFinalize(file))
