import Metal

/// Full-frame glyph pass for undecorated text on a uniform background.
final class GlyphPass {
    private let pipeline: any MTLRenderPipelineState

    init(device: any MTLDevice) throws {
        let library = try device.makeLibrary(source: Self.source, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "glyphVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "glyphFragment")
        descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    }

    private struct Quad {
        let rect: SIMD4<Int32>
        let origin: SIMD2<Int32>
        let color: SIMD4<UInt8>
    }

    private func quads(_ frame: FrameModel, page: GlyphPage) throws -> [Quad] {
        guard frame.cursor == nil, frame.images.isEmpty, frame.preedit == nil, !frame.held else {
            throw VTError.host("Glyph pass requires a plain text frame")
        }
        var result = [Quad]()
        for (row, line) in frame.lines.enumerated() {
            for (col, cell) in line.cells.enumerated() where cell.wide != 2 {
                guard cell.flags & ~3 == 0, line.selection == nil,
                      cell.background == nil || cell.background == frame.background else {
                    throw VTError.host("Glyph pass requires undecorated cells")
                }
                if cell.text.isEmpty || cell.text == " " { continue }
                let fg = cell.foreground ?? frame.foreground
                let tile = try page.tile(cell.text, flags: cell.flags)
                let x = col * frame.cellWidth * page.scale + tile.dx
                let y = row * frame.cellHeight * page.scale + tile.dy
                result.append(Quad(rect: .init(Int32(x), Int32(y), Int32(tile.width), Int32(tile.height)),
                    origin: .init(Int32(tile.x), Int32(tile.y)), color: .init(fg.r, fg.g, fg.b, tile.intrinsicColor ? 1 : 0)))
            }
        }
        return result
    }

    func encode(_ frame: FrameModel, atlas: MetalGlyphAtlas, into target: any MTLTexture,
                commands: any MTLCommandBuffer) throws {
        guard target.pixelFormat == .rgba8Unorm, target.width == frame.cols * frame.cellWidth * atlas.page.scale,
              target.height == frame.rows * frame.cellHeight * atlas.page.scale else {
            throw VTError.host("Glyph target does not match frame")
        }
        let items = try quads(frame, page: atlas.page)
        let pass = MTLRenderPassDescriptor()
        let attachment = pass.colorAttachments[0]!
        attachment.texture = target
        attachment.loadAction = .clear
        attachment.storeAction = .store
        let bg = frame.background
        attachment.clearColor = MTLClearColorMake(Double(bg.r)/255, Double(bg.g)/255, Double(bg.b)/255, 1)
        try atlas.encodeUploads(into: commands)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            throw VTError.host("Cannot begin glyph pass")
        }
        defer { encoder.endEncoding() }
        guard !items.isEmpty else { return }
        guard let buffer = target.device.makeBuffer(bytes: items, length: items.count * MemoryLayout<Quad>.stride,
                                                     options: .storageModeShared) else {
            throw VTError.host("Cannot stage glyphs")
        }
        var size = SIMD2<Float>(Float(target.width), Float(target.height))
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBuffer(buffer, offset: 0, index: 0)
        encoder.setVertexBytes(&size, length: MemoryLayout.size(ofValue: size), index: 1)
        encoder.setFragmentTexture(atlas.masks, index: 0)
        encoder.setFragmentTexture(atlas.colors, index: 1)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: items.count)
    }

    private static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct Quad { int4 rect; int2 origin; uchar4 color; };
    struct Vertex {
        float4 position [[position]];
        int2 offset [[flat]];
        uint4 color [[flat]];
    };
    vertex Vertex glyphVertex(uint v [[vertex_id]], uint i [[instance_id]],
                              device const Quad *items [[buffer(0)]], constant float2 &size [[buffer(1)]]) {
        Quad q = items[i];
        int2 pixel = q.rect.xy + int2(v & 1, v >> 1) * q.rect.zw;
        float2 clip = float2(pixel) / size * float2(2,-2) + float2(-1,1);
        return {float4(clip,0,1), q.origin - q.rect.xy, uint4(q.color)};
    }
    fragment float4 glyphFragment(Vertex in [[stage_in]], texture2d<float> masks [[texture(0)]],
                                  texture2d<float> colors [[texture(1)]],
                                  float4 previous [[color(0)]]) {
        uint2 uv = uint2(int2(in.position.xy) + in.offset);
        uint4 ink = in.color.a != 0 ? uint4(round(colors.read(uv) * 255.0f))
                                    : uint4(0, 0, 0, uint(round(masks.read(uv).r * 255.0f)));
        uint3 dst = uint3(round(previous.rgb * 255.0f)) * (255u - ink.a);
        uint3 src = in.color.rgb * ink.a;
        // Keep the two products separate until their fractional contributions are included.
        uint3 rgb = (src + dst + 2u + (src >> 8) + (dst >> 8)) >> 8;
        if (in.color.a != 0) rgb = ink.rgb + (dst + 127u) / 255u;
        return float4(float3(rgb) / 255.0f, 1);
    }
    """
}
