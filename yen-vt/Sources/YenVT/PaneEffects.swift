import Metal
import os

/// The custom shaders of one pane. They run over the finished picture of each frame.
final class PaneEffects: Sendable {
    /// When a shader gets frames that the terminal did not ask for.
    typealias Animation = ConfigurationValues.CustomShaderAnimation

    /// Two textures as large as the terminal's. The surface owns them, so a hidden pane holds none.
    struct Targets {
        fileprivate let front, back: any MTLTexture
    }

    typealias Compile = @Sendable ([String], MTLPixelFormat, any MTLDevice) throws -> [any MTLRenderPipelineState]

    private final class Passes: Sendable {
        let device: any MTLDevice
        let format: MTLPixelFormat
        let sources: [String]
        let sampler: any MTLSamplerState

        init(_ sources: [String], _ format: MTLPixelFormat, on device: any MTLDevice) throws {
            let descriptor = MTLSamplerDescriptor()
            descriptor.minFilter = .linear
            descriptor.magFilter = .linear
            guard let sampler = device.makeSamplerState(descriptor: descriptor) else {
                throw VTError.host("Missing shader sampler")
            }
            (self.sources, self.format, self.device, self.sampler) = (sources, format, device, sampler)
        }

        func fits(_ sources: [String], _ format: MTLPixelFormat, on device: any MTLDevice) -> Bool {
            self.device === device && self.format == format && self.sources == sources
        }
    }

    private struct Drawing {
        var shaders: [String] = []
        var animation = Animation.true
        var uniforms = ShaderUniforms()
        var passes: Passes? {
            didSet {
                pipelines = []
                uniforms.needsCursorStyle = true
            }
        }
        var pipelines: [any MTLRenderPipelineState] = []
    }

    private let drawing = OSAllocatedUnfairLock(uncheckedState: Drawing())
    private let compile: Compile
    private let compileQueue: DispatchQueue
    private let ready: @Sendable () -> Void
    private let failed: @Sendable (Error) -> Void

    /// `ready` says that new shaders wait for the next draw.
    init(compile: @escaping Compile = PaneEffects.pipelines, compileQueue: DispatchQueue = .global(qos: .userInitiated),
         ready: @escaping @Sendable () -> Void = {}, failed: @escaping @Sendable (Error) -> Void) {
        self.compileQueue = compileQueue
        (self.compile, self.ready, self.failed) = (compile, ready, failed)
    }

    var shaders: [String] { drawing.withLock { $0.shaders } }

    /// `shaders` is the result of `CustomShaders.load`. The clock of the shaders runs on.
    func setShaders(_ shaders: [String], animation: Animation) {
        drawing.withLock { state in
            if state.shaders != shaders { state.passes = nil }
            state.shaders = shaders
            state.animation = animation
        }
    }

    /// False while Metal compiles the shaders, and after it refused one.
    var run: Bool { drawing.withLock { !$0.pipelines.isEmpty } }

    func animates(focused: Bool) -> Bool {
        drawing.withLock { state in
            switch state.animation {
            case _ where state.shaders.isEmpty: false
            case .true: focused
            case .always: true
            case .false: false
            }
        }
    }

    /// Encode the passes and return the texture that holds the result. It stays valid until the next draw.
    /// A compile can take minutes, so the terminal shows without the shaders until Metal is done.
    func draw(_ frame: FrameModel, cursor: CursorPaint?, cells: any MTLTexture, targets kept: inout Targets?,
              commands: any MTLCommandBuffer, now: UInt64) throws -> any MTLTexture {
        try drawing.withLockUnchecked { state in
            // With linear blending a shader reads and writes light, as Metal.zig sets its texture formats.
            let format: MTLPixelFormat = frame.paint.blending == .native ? .rgba8Unorm : .rgba8Unorm_srgb
            if !state.shaders.isEmpty, state.passes?.fits(state.shaders, format, on: commands.device) != true {
                state.passes = try start(state.shaders, format, on: commands.device)
            }
            guard let passes = state.passes, !state.pipelines.isEmpty else {
                kept = nil
                return cells
            }
            state.uniforms.advance(frame, cursor: cursor, size: SIMD2(Float(cells.width), Float(cells.height)), now: now)
            let targets = try kept ?? Targets(front: target(like: cells), back: target(like: cells))
            kept = targets
            var (source, destination) = (cells, targets.front)
            let uniforms = try state.uniforms.buffer(on: commands.device)
            for pipeline in state.pipelines {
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

    /// A newer setting replaces the passes and a closed pane frees them, so nobody asks for a late result.
    private func start(_ shaders: [String], _ format: MTLPixelFormat, on device: any MTLDevice) throws -> Passes {
        let passes = try Passes(shaders, format, on: device)
        compileQueue.async { [weak self, weak passes, compile] in
            guard passes != nil else { return }
            let result = Result { try compile(shaders, format, device) }
            guard let self, let passes else { return }
            let current = drawing.withLock { state in
                guard state.passes === passes else { return false }
                state.pipelines = (try? result.get()) ?? []
                return true
            }
            guard current else { return }
            switch result {
            case .success: ready()
            case .failure(let error):
                failed(VTError.host("Metal refused a custom shader: \(error.localizedDescription)"))
            }
        }
        return passes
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
