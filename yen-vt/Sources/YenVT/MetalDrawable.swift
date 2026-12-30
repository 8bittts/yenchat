import Metal
import QuartzCore
import Synchronization

final class MetalDrawable: Sendable {
    typealias Surface = (width: Int, height: Int, format: MTLPixelFormat)

    // Only nextDrawable crosses queues. The host configures the layer on the main actor.
    private struct DrawableSource: @unchecked Sendable {
        private let layer: CAMetalLayer
        @MainActor init(_ layer: CAMetalLayer) { self.layer = layer }
        func next() -> (any CAMetalDrawable)? { layer.nextDrawable() }
    }

    private let drawables: DrawableSource
    typealias Pipelines = PanePipelines<any MTLRenderPipelineState>
    private let device: any MTLDevice
    private let resolve: Pipelines.Resolve

    @MainActor
    convenience init(device: any MTLDevice, layer: CAMetalLayer) throws {
        try self.init(device: device, layer: layer, pipelines: Pipelines())
    }

    @MainActor
    init(device: any MTLDevice, layer: CAMetalLayer, pipelines: Pipelines) throws {
        guard layer.device === device, layer.pixelFormat == .bgra8Unorm else {
            throw VTError.host("Expected a BGRA8 pane layer on the rendering device")
        }
        self.device = device
        drawables = DrawableSource(layer)
        resolve = pipelines.pipeline(for: device) { try Self.compile(device) }
    }

    private static func compile(_ device: any MTLDevice) throws -> any MTLRenderPipelineState {
        let library = try device.makeLibrary(source: Self.shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "paneVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "panePixel")
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        return try device.makeRenderPipelineState(descriptor: descriptor)
    }

    func acquire() -> FrameDestination? {
        guard let drawable = drawables.next() else { return nil }
        return FrameDestination(screen: drawable.texture) { [self] frame, commands in
            if let frame { try encode(source: frame, destination: drawable.texture, commands: commands) }
            commands.present(drawable)
        }
    }

    static func validate(source: any MTLTexture, destination: any MTLTexture) throws {
        try validate(source: (source.width, source.height, source.pixelFormat),
                     destination: (destination.width, destination.height, destination.pixelFormat))
    }

    static func validate(source: Surface, destination: Surface) throws {
        guard source.format == .rgba8Unorm, destination.format == .bgra8Unorm,
              source.width == destination.width, source.height == destination.height else {
            throw VTError.host("Pane drawable does not match the backing texture")
        }
    }

    func encode(source: any MTLTexture, destination: any MTLTexture, commands: any MTLCommandBuffer) throws {
        try Self.validate(source: source, destination: destination)
        guard source.device === device, destination.device === device,
              commands.device === device else {
            throw VTError.host("Pane textures and commands must share a Metal device")
        }
        let pipeline = try resolve()
        let pass = MTLRenderPassDescriptor()
        let color = pass.colorAttachments[0]!
        color.texture = destination
        color.loadAction = .dontCare
        color.storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
            throw VTError.host("Cannot begin pane presentation")
        }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(source, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    vertex float4 paneVertex(uint id [[vertex_id]]) {
        return float4(id == 1 ? 3.0f : -1.0f, id == 2 ? 3.0f : -1.0f, 0.0f, 1.0f);
    }

    fragment float4 panePixel(float4 position [[position]], texture2d<float, access::read> backing [[texture(0)]]) {
        return backing.read(uint2(position.xy));
    }
    """
}

@MainActor
final class PanePipelines<State: Sendable> {
    typealias Resolve = @Sendable () throws -> State

    private var entries: [ObjectIdentifier: (device: AnyObject, resolve: Resolve)] = [:]

    // Layer replacement must never wait on a compiler running on the drawable queue.
    func pipeline(for device: AnyObject, compile: @escaping Resolve) -> Resolve {
        let key = ObjectIdentifier(device)
        if let entry = entries[key] { return entry.resolve }
        let state = Mutex<State?>(nil)
        let resolve: Resolve = {
            try state.withLock { cached in
                if let cached { return cached }
                let pipeline = try compile()
                cached = pipeline
                return pipeline
            }
        }
        entries[key] = (device, resolve)
        return resolve
    }
}
