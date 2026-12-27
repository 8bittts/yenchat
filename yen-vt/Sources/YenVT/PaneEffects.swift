import Metal
import os
import Synchronization

/// The custom shaders of one pane. They run over the finished cells of each frame.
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
        let cells: any MTLRenderPipelineState
        let shaders: [any MTLRenderPipelineState]
        let sampler: any MTLSamplerState
    }

    private struct Settings {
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
    var isActive: Bool { settings.withLock { !$0.shaders.isEmpty } }

    /// `shaders` is the result of `CustomShaders.load`. The clock of the shaders runs on.
    func setShaders(_ shaders: [String], animation: Animation) {
        settings.withLock { $0 = Settings(shaders: shaders, animation: animation) }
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
        let shaders = self.shaders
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
            try compose(frame, cells: cells, at: canvas, into: targets.back, with: passes.cells, commands: commands)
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

    private func compose(_ frame: FrameModel, cells: any MTLTexture, at canvas: Canvas, into target: any MTLTexture,
                         with pipeline: any MTLRenderPipelineState, commands: any MTLCommandBuffer) throws {
        let paper = frame.background
        var origin = SIMD2(Int32(canvas.x), Int32(canvas.y))
        var background = SIMD4(Float(paper.r), Float(paper.g), Float(paper.b), 255) / 255
        try pass(into: target, commands: commands) { encoder in
            encoder.setRenderPipelineState(pipeline)
            encoder.setFragmentBytes(&origin, length: MemoryLayout.size(ofValue: origin), index: 0)
            encoder.setFragmentBytes(&background, length: MemoryLayout.size(ofValue: background), index: 1)
            encoder.setFragmentTexture(cells, index: 0)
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
                      shaders: custom, sampler: sampler)
    }

    private static let source = """
    #include <metal_stdlib>
    using namespace metal;

    vertex float4 effectVertex(uint id [[vertex_id]]) {
        return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f);
    }

    fragment float4 effectCells(float4 position [[position]], constant int2 &origin [[buffer(0)]],
                                constant float4 &background [[buffer(1)]],
                                texture2d<float, access::read> cells [[texture(0)]]) {
        int2 pixel = int2(position.xy) - origin;
        bool inside = all(pixel >= 0) && all(pixel < int2(cells.get_width(), cells.get_height()));
        return inside ? cells.read(uint2(pixel)) : background;
    }
    """
}
