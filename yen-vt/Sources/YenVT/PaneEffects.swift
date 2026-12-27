import Metal
import os
import Synchronization

/// The background image and the custom shaders of one pane. The image goes under its finished cells, the shaders over them.
final class PaneEffects: Sendable {
    /// The whole pane in pixels, and the place of the cells in it.
    struct Canvas: Equatable, Sendable {
        let width, height: Int
        let x, y: Int
    }

    struct Placed: Sendable {
        let effects: PaneEffects
        let canvas: Canvas
    }

    /// When a shader gets frames that the terminal did not ask for.
    enum Animation: Sendable { case focused, always, never }

    private struct Targets {
        let queue: any MTLCommandQueue
        let front, back: any MTLTexture

        func fits(_ canvas: Canvas, _ queue: any MTLCommandQueue) -> Bool {
            self.queue === queue && back.width == canvas.width && back.height == canvas.height
        }
    }

    private struct Passes {
        let device: any MTLDevice
        let sources: [String]
        let cells, image: any MTLRenderPipelineState
        let shaders: [any MTLRenderPipelineState]
        let sampler: any MTLSamplerState
    }

    private struct Settings {
        var background: BackgroundImage.Placement?
        var shaders: [String] = []
        var animation = Animation.focused
    }

    private struct Drawing {
        var uniforms = ShaderUniforms()
        var passes: Passes?
        var targets: Targets?
    }

    private let settings = Mutex(Settings())
    // Only draws take this lock, so the main thread never waits for the Metal compiler.
    private let drawing = OSAllocatedUnfairLock(uncheckedState: Drawing())
    private let failed: @Sendable (Error) -> Void

    init(failed: @escaping @Sendable (Error) -> Void) { self.failed = failed }

    var shaders: [String] { settings.withLock { $0.shaders } }
    var isActive: Bool { settings.withLock { $0.background != nil || !$0.shaders.isEmpty } }

    /// `shaders` is the result of `CustomShaders.load`. The clock of the shaders runs on.
    func setShaders(_ shaders: [String], animation: Animation) {
        settings.withLock { ($0.shaders, $0.animation) = (shaders, animation) }
    }

    func setBackground(_ background: BackgroundImage.Placement?) {
        settings.withLock { $0.background = background }
    }

    func animates(focused: Bool) -> Bool {
        settings.withLock { settings in
            switch settings.animation {
            case _ where settings.shaders.isEmpty: false
            case .focused: focused
            case .always: true
            case .never: false
            }
        }
    }

    /// Encode the passes and return the texture that holds the result. It stays valid until the next draw.
    func draw(_ frame: FrameModel, cursor: CursorPaint?, cells: any MTLTexture, on canvas: Canvas,
              commands: any MTLCommandBuffer, now: UInt64) throws -> any MTLTexture {
        let (shaders, background) = settings.withLock { ($0.shaders, $0.background) }
        return try drawing.withLockUnchecked { state in
            state.uniforms.advance(frame, cursor: cursor, on: canvas, now: now)
            if state.passes?.device !== commands.device || state.passes?.sources != shaders {
                state.passes = try compile(shaders, on: commands.device)
            }
            if state.targets?.fits(canvas, commands.commandQueue) != true {
                state.targets = Targets(queue: commands.commandQueue, front: try target(canvas, commands.device),
                                        back: try target(canvas, commands.device))
            }
            guard let passes = state.passes, let targets = state.targets else {
                throw VTError.host("Missing shader passes")
            }
            try compose(frame, over: background, cells: cells, at: canvas, into: targets.back,
                        with: background == nil ? passes.cells : passes.image, commands: commands)
            guard !passes.shaders.isEmpty else { return targets.back }
            let uniforms = try state.uniforms.buffer(on: commands.device)
            var (source, destination) = (targets.back, targets.front)
            for pipeline in passes.shaders {
                try pass(into: destination, commands: commands) { encoder in
                    encoder.setRenderPipelineState(pipeline)
                    encoder.setFragmentBuffer(uniforms, offset: 0, index: 1)
                    encoder.setFragmentTexture(source, index: 0)
                    encoder.setFragmentSamplerState(passes.sampler, index: 0)
                }
                swap(&source, &destination)
            }
            return source
        }
    }

    private func compose(_ frame: FrameModel, over picture: BackgroundImage.Placement?, cells: any MTLTexture, at canvas: Canvas,
                         into target: any MTLTexture, with pipeline: any MTLRenderPipelineState, commands: any MTLCommandBuffer) throws {
        let paper = frame.background
        var origin = SIMD2(Int32(canvas.x), Int32(canvas.y))
        var background = SIMD4(Float(paper.r), Float(paper.g), Float(paper.b), 255) / 255
        try pass(into: target, commands: commands) { encoder in
            encoder.setRenderPipelineState(pipeline)
            encoder.setFragmentBytes(&origin, length: MemoryLayout.size(ofValue: origin), index: 0)
            encoder.setFragmentBytes(&background, length: MemoryLayout.size(ofValue: background), index: 1)
            encoder.setFragmentTexture(cells, index: 0)
            if let picture {
                var uniforms = picture.uniforms(on: canvas)
                encoder.setFragmentBytes(&uniforms, length: MemoryLayout.size(ofValue: uniforms), index: 2)
                encoder.setFragmentTexture(picture.image.texture, index: 1)
            }
        }
    }

    private func pass(into target: any MTLTexture, commands: any MTLCommandBuffer,
                      _ prepare: (any MTLRenderCommandEncoder) -> Void) throws {
        let pass = MTLRenderPassDescriptor()
        let color = pass.colorAttachments[0]!
        color.texture = target
        color.loadAction = .dontCare
        color.storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            throw VTError.host("Cannot begin a shader pass")
        }
        prepare(encoder)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    private func target(_ canvas: Canvas, _ device: any MTLDevice) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: canvas.width,
                                                                  height: canvas.height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .private
        guard let texture = device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Missing shader texture")
        }
        return texture
    }

    private func compile(_ shaders: [String], on device: any MTLDevice) throws -> Passes {
        let own = try device.makeLibrary(source: Self.source, options: nil)
        func pipeline(_ fragment: (any MTLFunction)?) throws -> any MTLRenderPipelineState {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = own.makeFunction(name: "effectVertex")
            descriptor.fragmentFunction = fragment
            descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
            return try device.makeRenderPipelineState(descriptor: descriptor)
        }
        let descriptor = MTLSamplerDescriptor()
        descriptor.minFilter = .linear
        descriptor.magFilter = .linear
        guard let sampler = device.makeSamplerState(descriptor: descriptor) else {
            throw VTError.host("Missing shader sampler")
        }
        var custom: [any MTLRenderPipelineState] = []
        do {
            custom = try shaders.map {
                try pipeline(device.makeLibrary(source: $0, options: nil).makeFunction(name: "main0"))
            }
        } catch {
            failed(VTError.host("Metal refused a custom shader: \(error.localizedDescription)"))
        }
        return Passes(device: device, sources: shaders, cells: try pipeline(own.makeFunction(name: "effectCells")),
                      image: try pipeline(own.makeFunction(name: "effectImage")),
                      shaders: custom, sampler: sampler)
    }

    private static let source = """
    #include <metal_stdlib>
    using namespace metal;

    vertex float4 effectVertex(uint id [[vertex_id]]) {
        return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f);
    }

    static float4 over(float2 position, int2 origin, texture2d<float, access::read> cells, float4 paper) {
        int2 pixel = int2(position) - origin;
        if (any(pixel < 0) || any(pixel >= int2(cells.get_width(), cells.get_height()))) return paper;
        float4 ink = cells.read(uint2(pixel));
        return ink + paper * (1.0f - ink.a);
    }

    fragment float4 effectCells(float4 position [[position]], constant int2 &origin [[buffer(0)]],
                                constant float4 &background [[buffer(1)]],
                                texture2d<float, access::read> cells [[texture(0)]]) {
        return over(position.xy, origin, cells, background);
    }

    struct Picture {
        float2 offset, scale;
        float opacity;
        uint repeats;
    };

    // The engine's bg_image_fragment without linear blending.
    fragment float4 effectImage(float4 position [[position]], constant int2 &origin [[buffer(0)]],
                                constant float4 &background [[buffer(1)]], constant Picture &picture [[buffer(2)]],
                                texture2d<float, access::read> cells [[texture(0)]],
                                texture2d<float> image [[texture(1)]]) {
        constexpr sampler pixels(coord::pixel, address::clamp_to_zero, filter::linear);
        float2 at = (position.xy - picture.offset) * picture.scale;
        float2 size = float2(image.get_width(), image.get_height());
        if (picture.repeats) at = fmod(fmod(at, size) + size, size);
        float4 color = image.sample(pixels, at);
        color.rgb = select(pow(color.rgb, 1.0f / 2.4f) * 1.055f - 0.055f, color.rgb * 12.92f, color.rgb <= 0.0031308f);
        color.rgb *= color.a;
        color *= min(picture.opacity, 1.0f / background.a);
        color += max(float4(0), float4(background.rgb, 1) * (1.0f - color.a));
        return over(position.xy, origin, cells, color * background.a);
    }
    """
}
