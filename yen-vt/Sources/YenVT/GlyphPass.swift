import Metal
import Synchronization

struct GlyphPresentation {
    let target: any MTLTexture
    let layout: GlyphLayout
    fileprivate let patternTexture: (any MTLTexture)?
    fileprivate let curlTexture: (any MTLTexture)?
}

final class GlyphPass {
    private let device: any MTLDevice
    private let library: any MTLLibrary
    /// Metal wants the formats of all textures of a pass, so a pass with a screen has its own pipelines.
    private lazy var alone = Result { try pipeline(vertex: "glyphVertex", fragment: "glyphFragment", writes: [.all]) }
    private lazy var beside = Result { try pipeline(vertex: "glyphVertex", fragment: "glyphFragment", writes: [.all, []]) }
    private lazy var screen = Result { try pipeline(vertex: "screenVertex", fragment: "screenFragment", writes: [[], .all]) }
    // A draw takes the buffer and gives it back when the GPU is done with it.
    private final class Spare: Sendable {
        struct Buffer: @unchecked Sendable { let metal: any MTLBuffer }
        let buffer = Mutex<Buffer?>(nil)
    }
    private let spare = Spare()
    private(set) var buffersMade = 0

    init(device: any MTLDevice) throws {
        guard MemoryLayout<GlyphQuad>.stride == 32, MemoryLayout<GlyphQuad>.offset(of: \.opacity) == 28,
              MemoryLayout<GlyphQuad>.offset(of: \.paper) == 29,
              // Metal reads a whole stride, so a size below it would read past the value.
              MemoryLayout<Blend>.size == 32, MemoryLayout<ImagePlace>.size == 32,
              MemoryLayout<BackgroundImage.Placement.Uniforms>.size == 24 else {
            throw VTError.host("Unexpected Metal struct layout")
        }
        self.device = device
        library = try device.makeLibrary(source: Self.source, options: nil)
    }

    private func pipeline(vertex: String, fragment: String, writes: [MTLColorWriteMask]) throws -> any MTLRenderPipelineState {
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: vertex)
        descriptor.fragmentFunction = library.makeFunction(name: fragment)
        for (index, mask) in writes.enumerated() {
            descriptor.colorAttachments[index].pixelFormat = index == 0 ? .rgba8Unorm : .bgra8Unorm
            descriptor.colorAttachments[index].writeMask = mask
        }
        return try device.makeRenderPipelineState(descriptor: descriptor)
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
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Cannot stage underline coverage")
        }
        texture.replace(region: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0,
                        withBytes: mask.coverage, bytesPerRow: w)
        return texture
    }

    /// Images need a texture each, so they split the quads into several draws.
    private func draw(_ items: [GlyphQuad], of frame: FrameModel, images: [UInt64: any MTLTexture], scale: Int,
                      with encoder: any MTLRenderCommandEncoder) {
        func draw(_ range: Range<Int>) {
            guard !range.isEmpty else { return }
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4,
                                   instanceCount: range.count, baseInstance: range.lowerBound)
        }
        var start = 0
        for (index, item) in items.enumerated() where item.color.w == GlyphQuad.image {
            draw(start..<index)
            start = index + 1
            let image = frame.images[Int(item.origin.x)]
            var place = ImagePlace(image, in: frame, scale: scale)
            encoder.setFragmentTexture(images[image.generation], index: 4)
            encoder.setFragmentBytes(&place, length: MemoryLayout<ImagePlace>.stride, index: 1)
            draw(index..<index + 1)
        }
        draw(start..<items.count)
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
    /// `target` gets the rows that changed, and `screen` the whole picture.
    @discardableResult
    func encode(_ frame: FrameModel, atlas: MetalGlyphAtlas, into target: any MTLTexture, screen: (any MTLTexture)? = nil,
                commands: any MTLCommandBuffer, previous: GlyphPresentation? = nil) throws -> GlyphPresentation {
        guard target.pixelFormat == .rgba8Unorm,
              target.width == frame.pixels(atlas.page.scale).width,
              target.height == frame.pixels(atlas.page.scale).height else {
            throw VTError.host("Glyph target does not match frame")
        }
        if let screen { try MetalDrawable.validate(source: target, destination: screen) }
        let prior = previous?.target === target ? previous?.layout : nil
        let layout = try atlas.layout(frame, previous: prior)
        let patterns = try texture(for: layout.patterns, previous: prior?.patterns, cached: previous?.patternTexture)
        let curl = try texture(for: layout.curl, previous: prior?.curl, cached: previous?.curlTexture)
        let presentation = GlyphPresentation(target: target, layout: layout, patternTexture: patterns, curlTexture: curl)
        let items = layout.batches()
        guard !items.isEmpty || screen != nil else { return presentation }
        let pass = MTLRenderPassDescriptor()
        let attachment = pass.colorAttachments[0]!
        attachment.texture = target
        attachment.loadAction = layout.rows.count == frame.rows ? .dontCare : .load
        attachment.storeAction = .store
        if let screen {
            let shown = pass.colorAttachments[1]!
            shown.texture = screen
            shown.loadAction = .dontCare
            shown.storeAction = .store
        }
        try atlas.encodeUploads(into: commands)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            throw VTError.host("Cannot begin glyph pass")
        }
        defer { encoder.endEncoding() }
        if !items.isEmpty {
            encoder.setRenderPipelineState(try (screen == nil ? alone : beside).get())
            try draw(items, of: frame, atlas: atlas, patterns: patterns, curl: curl, into: target, commands: commands,
                     with: encoder)
        }
        if screen != nil {
            encoder.setRenderPipelineState(try self.screen.get())
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        }
        return presentation
    }

    private func draw(_ items: [GlyphQuad], of frame: FrameModel, atlas: MetalGlyphAtlas, patterns: (any MTLTexture)?,
                      curl: (any MTLTexture)?, into target: any MTLTexture, commands: any MTLCommandBuffer,
                      with encoder: any MTLRenderCommandEncoder) throws {
        let images = try frame.imagePixels.mapValues { pixels in
            guard let texture = pixels.texture(on: device) else { throw VTError.host("Cannot stage an image") }
            return texture
        }
        let buffer = try stage(items, for: commands)
        var place = SIMD4<Int32>(Int32(target.width), Int32(target.height),
                                 Int32(frame.margins.left), Int32(frame.margins.top))
        encoder.setVertexBuffer(buffer, offset: 0, index: 0)
        encoder.setVertexBytes(&place, length: MemoryLayout.size(ofValue: place), index: 1)
        var blend = Blend(frame.paint)
        encoder.setFragmentBytes(&blend, length: MemoryLayout<Blend>.stride, index: 0)
        encoder.setFragmentTexture(atlas.masks, index: 0)
        encoder.setFragmentTexture(atlas.colors, index: 1)
        encoder.setFragmentTexture(patterns ?? atlas.masks, index: 2)
        encoder.setFragmentTexture(curl ?? atlas.masks, index: 3)
        // Metal needs every argument bound, also in a frame without an image.
        var none = SIMD8<Float>.zero
        encoder.setFragmentBytes(&none, length: MemoryLayout.size(ofValue: none), index: 1)
        encoder.setFragmentTexture(atlas.masks, index: 4)
        var picture = frame.paint.picture?.uniforms(on: target) ?? .init()
        encoder.setFragmentBytes(&picture, length: MemoryLayout.stride(ofValue: picture), index: 2)
        encoder.setFragmentTexture(frame.paint.picture?.image.texture ?? atlas.masks, index: 5)
        draw(items, of: frame, images: images, scale: atlas.page.scale, with: encoder)
    }

    /// The layout must match Blend in the Metal library.
    private struct Blend {
        let weights: SIMD3<Float>
        let wide, linear, corrected, pictured: Bool
        /// Swift ends a value at its last field, and Metal fills it up to its alignment.
        private let fill = (UInt32.zero, UInt32.zero, UInt32.zero)

        init(_ paint: PaintSettings) {
            weights = SIMD3(paint.weights)
            wide = paint.displayP3
            linear = paint.blending != .native
            corrected = paint.blending == .corrected
            pictured = paint.picture != nil
        }
    }

    // The functions and the matrices are those of renderer/shaders/shaders.metal.
    private static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct Quad { int4 rect; int2 origin; uchar4 color; uchar opacity; uchar paper[3]; };
    struct Place { float4 target, source; };
    struct Blend { float3 weights; bool wide, linear, corrected, pictured; };
    struct Picture { float2 offset, scale; float opacity; uint repeats; };
    struct Vertex {
        float4 position [[position]];
        float2 spot;
        int2 offset [[flat]];
        uint4 color [[flat]];
        uint opacity [[flat]];
        float3 paper [[flat]];
    };
    vertex Vertex glyphVertex(uint v [[vertex_id]], uint i [[instance_id]],
                              device const Quad *items [[buffer(0)]], constant int4 &place [[buffer(1)]]) {
        Quad q = items[i];
        int2 corner = q.rect.xy + place.zw;
        int2 pixel = corner + int2(v & 1, v >> 1) * q.rect.zw;
        float2 clip = float2(pixel) / float2(place.xy) * float2(2,-2) + float2(-1,1);
        return {float4(clip,0,1), float2(pixel - place.zw), q.origin - corner, uint4(q.color), q.opacity,
                float3(q.paper[0], q.paper[1], q.paper[2]) / 255.0f};
    }
    vertex float4 screenVertex(uint id [[vertex_id]]) {
        return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f);
    }
    struct Screen { float4 color [[color(1)]]; };
    fragment Screen screenFragment(float4 cells [[color(0)]]) { return {cells}; }
    float3 decoded(float3 v) {
        return select(pow((v + 0.055f) / 1.055f, 2.4f), v / 12.92f, v <= 0.04045f);
    }
    float3 encoded(float3 v) {
        v = max(v, 0.0f);
        return select(pow(v, 1.0f / 2.4f) * 1.055f - 0.055f, v * 12.92f, v <= 0.0031308f);
    }
    constant float3x3 wideColor = transpose(float3x3(2.40414768, -0.99010704, -0.39759019,
                                                     -0.84239098, 1.79905954, 0.01597023,
                                                     0.04838763, -0.09752546, 1.27393636))
        * transpose(float3x3(0.4360747, 0.3850649, 0.1430804, 0.2225045, 0.7168786, 0.0606169,
                             0.0139322, 0.0971045, 0.7141733));
    // The light of a premultiplied sRGB pixel of a color glyph.
    float3 light(uint4 ink, constant Blend &blend) {
        if (ink.a == 0) return 0;
        float3 rgb = decoded(float3(ink.rgb) / float(ink.a));
        return blend.wide ? wideColor * rgb : rgb;
    }
    float4 linearBlend(uint4 ink, Vertex in, float4 previous, constant Blend &blend) {
        float a = ink.a / 255.0f;
        float4 color = float4(light(ink, blend), 1);
        if (in.color.a != 1) {
            color = float4(decoded(float3(in.color.rgb) / 255.0f), 1) * (in.opacity / 255.0f);
            float front = dot(color.rgb, blend.weights), back = dot(decoded(in.paper), blend.weights);
            if (blend.corrected && abs(front - back) > 0.001f) {
                float mixed = decoded(mix(encoded(back), encoded(front), a)).x;
                a = saturate((mixed - back) / (front - back));
            }
        }
        color *= a;
        color += float4(decoded(previous.rgb), previous.a) * (1 - color.a);
        return float4(encoded(color.rgb), color.a);
    }
    // bg_image_fragment: the picture over the opaque background, and then the opacity of both.
    float4 backdrop(float2 place, float3 paper, float opacity, texture2d<float> image, constant Picture &picture,
                    constant Blend &blend) {
        if (blend.linear) paper = decoded(paper);
        float4 color = 0;
        if (blend.pictured) {
            constexpr sampler pixels(coord::pixel, address::clamp_to_zero, filter::linear);
            float2 size = float2(image.get_width(), image.get_height());
            float2 at = (place - picture.offset) * picture.scale;
            if (picture.repeats) at = fmod(fmod(at, size) + size, size);
            color = image.sample(pixels, at);
            if (!blend.linear) color.rgb = encoded(color.rgb);
            color.rgb *= color.a;
            color *= min(picture.opacity, 1.0f / opacity);
        }
        color += max(float4(0), float4(paper, 1) * (1 - color.a));
        color *= opacity;
        return float4(blend.linear ? encoded(color.rgb) : color.rgb, color.a);
    }
    fragment float4 glyphFragment(Vertex in [[stage_in]], texture2d<float> masks [[texture(0)]],
                                  texture2d<float> colors [[texture(1)]],
                                  texture2d<float> patterns [[texture(2)]],
                                  texture2d<float> curl [[texture(3)]],
                                  texture2d<float> image [[texture(4)]],
                                  texture2d<float> wallpaper [[texture(5)]],
                                  constant Blend &blend [[buffer(0)]],
                                  constant Place &place [[buffer(1)]],
                                  constant Picture &picture [[buffer(2)]],
                                  float4 previous [[color(0)]]) {
        if (in.color.a == 2 && in.opacity == 255) return float4(float3(in.color.rgb) / 255.0f, 1);
        if (in.color.a == \(GlyphQuad.backdrop)) {
            return backdrop(in.position.xy, float3(in.color.rgb) / 255.0f, in.opacity / 255.0f, wallpaper, picture, blend);
        }
        if (in.color.a == \(GlyphQuad.image)) {
            constexpr sampler smooth(coord::pixel, address::clamp_to_edge, filter::linear);
            float2 part = (in.spot - place.target.xy) / place.target.zw;
            float4 color = image.sample(smooth, place.source.xy + part * place.source.zw);
            if (!blend.linear) color.rgb = encoded(color.rgb);
            color.rgb *= color.a;
            float3 prior = blend.linear ? decoded(previous.rgb) : previous.rgb;
            color += float4(prior, previous.a) * (1 - color.a);
            return float4(blend.linear ? encoded(color.rgb) : color.rgb, color.a);
        }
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
        if (blend.linear) return linearBlend(ink, in, previous, blend);
        if (in.color.a == 1 && blend.wide) ink.rgb = uint3(round(encoded(light(ink, blend)) * ink.a));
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
