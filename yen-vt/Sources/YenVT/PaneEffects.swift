import Metal
import os
import Synchronization

/// The custom shaders of one pane. They run over the finished picture of each frame.
final class PaneEffects: Sendable {
    /// When a shader gets frames that the terminal did not ask for.
    typealias Animation = ConfigurationValues.CustomShaderAnimation

    /// Two textures as large as the terminal's. The surface owns them, so a hidden pane holds none.
    struct Targets {
        fileprivate let front, back: any MTLTexture
    }

    typealias Compile = @Sendable ([String], MTLPixelFormat, any MTLDevice) throws -> [any MTLRenderPipelineState]

    private struct Passes {
        let device: any MTLDevice
        let format: MTLPixelFormat
        let sources: [String]
        let shaders: [any MTLRenderPipelineState]
        let sampler: any MTLSamplerState
    }

    private struct Settings {
        var shaders: [String] = []
        var animation = Animation.true
    }

    private struct Drawing {
        var uniforms = ShaderUniforms()
        var passes: Passes?
    }

    private let settings = Mutex(Settings())
    // Only draws take this lock, so the main thread never waits for the Metal compiler.
    private let drawing = OSAllocatedUnfairLock(uncheckedState: Drawing())
    private let compile: Compile
    private let failed: @Sendable (Error) -> Void

    init(compile: @escaping Compile = PaneEffects.pipelines, failed: @escaping @Sendable (Error) -> Void) {
        (self.compile, self.failed) = (compile, failed)
    }

    var shaders: [String] { settings.withLock { $0.shaders } }

    /// `shaders` is the result of `CustomShaders.load`. The clock of the shaders runs on.
    func setShaders(_ shaders: [String], animation: Animation) {
        settings.withLock { $0 = Settings(shaders: shaders, animation: animation) }
    }

    func animates(focused: Bool) -> Bool {
        settings.withLock { settings in
            switch settings.animation {
            case _ where settings.shaders.isEmpty: false
            case .true: focused
            case .always: true
            case .false: false
            }
        }
    }

    /// Encode the passes and return the texture that holds the result. It stays valid until the next draw.
    func draw(_ frame: FrameModel, cursor: CursorPaint?, cells: any MTLTexture, targets kept: inout Targets?,
              commands: any MTLCommandBuffer, now: UInt64) throws -> any MTLTexture {
        let shaders = self.shaders
        return try drawing.withLockUnchecked { state in
            guard !shaders.isEmpty else {
                (state.passes, kept) = (nil, nil)
                return cells
            }
            state.uniforms.advance(frame, cursor: cursor, size: SIMD2(Float(cells.width), Float(cells.height)), now: now)
            // With linear blending a shader reads and writes light, as Metal.zig sets its texture formats.
            let format: MTLPixelFormat = frame.paint.blending == .native ? .rgba8Unorm : .rgba8Unorm_srgb
            if state.passes?.device !== commands.device || state.passes?.sources != shaders || state.passes?.format != format {
                state.passes = try passes(shaders, format, on: commands.device)
            }
            guard let passes = state.passes, !passes.shaders.isEmpty else {
                kept = nil
                return cells
            }
            let targets = try kept ?? Targets(front: target(like: cells), back: target(like: cells))
            kept = targets
            var (source, destination) = (cells, targets.front)
            let uniforms = try state.uniforms.buffer(on: commands.device)
            for pipeline in passes.shaders {
                let input = try view(source, format)
                try pass(into: view(destination, format), commands: commands) { encoder in
                    encoder.setRenderPipelineState(pipeline)
                    encoder.setFragmentBuffer(uniforms, offset: 0, index: 1)
                    encoder.setFragmentTexture(input, index: 0)
                    encoder.setFragmentSamplerState(passes.sampler, index: 0)
                }
                (source, destination) = (destination, destination === targets.front ? targets.back : targets.front)
            }
            return source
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

    private func view(_ texture: any MTLTexture, _ format: MTLPixelFormat) throws -> any MTLTexture {
        if texture.pixelFormat == format { return texture }
        guard let view = texture.makeTextureView(pixelFormat: format) else { throw VTError.host("Missing shader texture") }
        return view
    }

    private func target(like cells: any MTLTexture) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: cells.width,
                                                                  height: cells.height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .private
        guard let texture = cells.device.makeTexture(descriptor: descriptor) else {
            throw VTError.host("Missing shader texture")
        }
        return texture
    }

    private func passes(_ shaders: [String], _ format: MTLPixelFormat, on device: any MTLDevice) throws -> Passes {
        let descriptor = MTLSamplerDescriptor()
        descriptor.minFilter = .linear
        descriptor.magFilter = .linear
        guard let sampler = device.makeSamplerState(descriptor: descriptor) else {
            throw VTError.host("Missing shader sampler")
        }
        var pipelines: [any MTLRenderPipelineState] = []
        do {
            pipelines = try compile(shaders, format, device)
        } catch {
            failed(VTError.host("Metal refused a custom shader: \(error.localizedDescription)"))
        }
        return Passes(device: device, format: format, sources: shaders, shaders: pipelines, sampler: sampler)
    }

    static func pipelines(_ shaders: [String], _ format: MTLPixelFormat,
                          on device: any MTLDevice) throws -> [any MTLRenderPipelineState] {
        let vertex = try device.makeLibrary(source: Self.vertex, options: nil).makeFunction(name: "effectVertex")
        return try shaders.map {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = vertex
            descriptor.fragmentFunction = try device.makeLibrary(source: $0, options: nil).makeFunction(name: "main0")
            descriptor.colorAttachments[0].pixelFormat = format
            return try device.makeRenderPipelineState(descriptor: descriptor)
        }
    }

    private static let vertex = """
    #include <metal_stdlib>
    using namespace metal;

    vertex float4 effectVertex(uint id [[vertex_id]]) {
        return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f);
    }
    """
}
