import Metal
import Synchronization

struct GlyphPresentation {
    let target: any MTLTexture
    let layout: GlyphLayout
    fileprivate let patternTexture: (any MTLTexture)?
    fileprivate let curlTexture: (any MTLTexture)?
}

final class GlyphPass {
    private let pipeline: any MTLRenderPipelineState
    // A draw takes the buffer and gives it back when the GPU is done with it.
    private final class Spare: Sendable {
        struct Buffer: @unchecked Sendable { let metal: any MTLBuffer }
        let buffer = Mutex<Buffer?>(nil)
    }
    private let spare = Spare()
    private(set) var buffersMade = 0

    init(device: any MTLDevice) throws {
        guard MemoryLayout<GlyphQuad>.stride == 32, MemoryLayout<GlyphQuad>.offset(of: \.opacity) == 28 else {
            throw VTError.host("Unexpected Metal quad layout")
        }
        let library = try device.makeLibrary(source: Self.source, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "glyphVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "glyphFragment")
        descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    }

    private func texture(for mask: (any UnderlineMask)?, previous: (any UnderlineMask)?,
                         cached: (any MTLTexture)?) throws -> (any MTLTexture)? {
        guard let mask else { return nil }
        if previous === mask, let cached { return cached }
        let w = mask.pitch, h = mask.coverage.count / w
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r8Unorm, width: w, height: h,
                                                                 mipmapped: false)
        descriptor.storageMode = .shared
        descriptor.usage = .shaderRead
        guard let texture = pipeline.device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Cannot stage underline coverage")
        }
        texture.replace(region: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0,
                        withBytes: mask.coverage, bytesPerRow: w)
        return texture
    }

    private func stage(_ items: [GlyphQuad], for commands: any MTLCommandBuffer) throws -> any MTLBuffer {
        let length = items.count * MemoryLayout<GlyphQuad>.stride
        var buffer = spare.buffer.withLock { $0.take() }?.metal
        if buffer.map({ $0.length < length }) ?? true {
            buffer = commands.device.makeBuffer(length: 2 * length, options: .storageModeShared)
            buffersMade += 1
        }
        guard let buffer else { throw VTError.host("Cannot stage glyphs") }
        items.withUnsafeBytes { buffer.contents().copyMemory(from: $0.baseAddress!, byteCount: length) }
        commands.addCompletedHandler { [spare, used = Spare.Buffer(metal: buffer)] _ in
            spare.buffer.withLock { $0 = used }
        }
        return buffer
    }

    /// Supply only the last successful draw. A failed command invalidates the backing image and the atlas.
    @discardableResult
    func encode(_ frame: FrameModel, atlas: MetalGlyphAtlas, into target: any MTLTexture,
                commands: any MTLCommandBuffer, previous: GlyphPresentation? = nil) throws -> GlyphPresentation {
        guard target.pixelFormat == .rgba8Unorm,
              target.width == frame.pixels(atlas.page.scale).width,
              target.height == frame.pixels(atlas.page.scale).height else {
            throw VTError.host("Glyph target does not match frame")
        }
        let prior = previous?.target === target ? previous?.layout : nil
        let layout = try atlas.layout(frame, previous: prior)
        let patterns = try texture(for: layout.patterns, previous: prior?.patterns, cached: previous?.patternTexture)
        let curl = try texture(for: layout.curl, previous: prior?.curl, cached: previous?.curlTexture)
        let presentation = GlyphPresentation(target: target, layout: layout, patternTexture: patterns, curlTexture: curl)
        let items = layout.batches()
        guard !items.isEmpty else { return presentation }
        let pass = MTLRenderPassDescriptor()
        let attachment = pass.colorAttachments[0]!
        attachment.texture = target
        attachment.loadAction = layout.rows.count == frame.rows ? .dontCare : .load
        attachment.storeAction = .store
        try atlas.encodeUploads(into: commands)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            throw VTError.host("Cannot begin glyph pass")
        }
        defer { encoder.endEncoding() }
        let buffer = try stage(items, for: commands)
        var place = SIMD4<Int32>(Int32(target.width), Int32(target.height),
                                 Int32(frame.margins.left), Int32(frame.margins.top))
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBuffer(buffer, offset: 0, index: 0)
        encoder.setVertexBytes(&place, length: MemoryLayout.size(ofValue: place), index: 1)
        encoder.setFragmentTexture(atlas.masks, index: 0)
        encoder.setFragmentTexture(atlas.colors, index: 1)
        encoder.setFragmentTexture(patterns ?? atlas.masks, index: 2)
        encoder.setFragmentTexture(curl ?? atlas.masks, index: 3)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: items.count)
        return presentation
    }

    private static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct Quad { int4 rect; int2 origin; uchar4 color; uchar opacity; };
    struct Vertex {
        float4 position [[position]];
        int2 offset [[flat]];
        uint4 color [[flat]];
        uint opacity [[flat]];
    };
    vertex Vertex glyphVertex(uint v [[vertex_id]], uint i [[instance_id]],
                              device const Quad *items [[buffer(0)]], constant int4 &place [[buffer(1)]]) {
        Quad q = items[i];
        int2 corner = q.rect.xy + place.zw;
        int2 pixel = corner + int2(v & 1, v >> 1) * q.rect.zw;
        float2 clip = float2(pixel) / float2(place.xy) * float2(2,-2) + float2(-1,1);
        return {float4(clip,0,1), q.origin - corner, uint4(q.color), q.opacity};
    }
    fragment float4 glyphFragment(Vertex in [[stage_in]], texture2d<float> masks [[texture(0)]],
                                  texture2d<float> colors [[texture(1)]],
                                  texture2d<float> patterns [[texture(2)]],
                                  texture2d<float> curl [[texture(3)]],
                                  float4 previous [[color(0)]]) {
        if (in.color.a == 2 && in.opacity == 255) return float4(float3(in.color.rgb) / 255.0f, 1);
        if (in.color.a == \(GlyphQuad.backdrop)) return float4(float3(in.color.rgb) / 255.0f, 1) * (in.opacity / 255.0f);
        uint2 uv = uint2(int2(in.position.xy) + in.offset);
        uint4 ink;
        if (in.color.a == 2) {
            ink = uint4(0, 0, 0, 255);
        } else if (in.color.a == \(GlyphQuad.pattern)) {
            uv.x %= patterns.get_width();
            ink = uint4(0, 0, 0, uint(round(patterns.read(uv).r * 255.0f)));
        } else if (in.color.a == \(GlyphQuad.curl)) {
            ink = uint4(0, 0, 0, uint(round(curl.read(uv).r * 255.0f)));
        } else {
            ink = in.color.a == 1 ? uint4(round(colors.read(uv) * 255.0f))
                                  : uint4(0, 0, 0, uint(round(masks.read(uv).r * 255.0f)));
        }
        if (in.opacity != 255) {
            uint coverage = ink.a * in.opacity;
            uint4 prior = uint4(round(previous * 255.0f));
            uint4 mixed = (uint4(in.color.rgb, 255u) * coverage + prior * (65025u - coverage) + 32512u) / 65025u;
            return float4(mixed) / 255.0f;
        }
        uint4 dst = uint4(round(previous * 255.0f)) * (255u - ink.a);
        uint4 src = uint4(in.color.rgb, 255u) * ink.a;
        // Keep the two products separate until their fractional contributions are included.
        uint4 mixed = (src + dst + 2u + (src >> 8) + (dst >> 8)) >> 8;
        if (in.color.a == 1) mixed = ink + (dst + 127u) / 255u;
        return float4(mixed) / 255.0f;
    }
    """
}
