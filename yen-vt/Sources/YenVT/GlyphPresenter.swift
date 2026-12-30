import Foundation
import Metal
import Synchronization

final class FrameStore<Backing>: Sendable {
    final class Ticket: Sendable {}
    private struct State {
        var backing: Backing?
        var pending: Ticket?
    }
    private let state = Mutex(State())

    func encode(_ body: (inout Backing?) throws -> Void) throws -> Ticket {
        try state.withLock { state in
            guard state.pending == nil else { throw VTError.host("Previous draw is still in flight") }
            let ticket = Ticket()
            do {
                try body(&state.backing)
                state.pending = ticket
                return ticket
            } catch {
                state.backing = nil
                throw error
            }
        }
    }

    @discardableResult
    func finish(_ ticket: Ticket, success: Bool) -> Bool {
        state.withLock { state in
            guard state.pending === ticket else { return false }
            state.pending = nil
            if !success { state.backing = nil }
            return true
        }
    }
}

/// The GPU did not finish a frame that it accepted.
struct DrawFailure: Error { let reason: (any Error)? }

final class GlyphPresenter: Sendable {
    private struct Backing {
        let raster: GlyphRaster
        let atlas: MetalGlyphAtlas
        let pass: GlyphPass
        let target: any MTLTexture
        var previous: GlyphPresentation?
        var shaderTargets: PaneEffects.Targets?
    }
    private let store = FrameStore<Backing>()
    private let queue: any MTLCommandQueue
    private let raster: @Sendable (Int, GlyphRaster?) throws -> GlyphRaster

    convenience init(device: any MTLDevice, font: FontSpec) throws {
        try self.init(device: device) { scale, _ in .points(font, scale: scale) }
    }

    convenience init(device: any MTLDevice, pane: Pane, queue: (any MTLCommandQueue)? = nil) throws {
        try self.init(device: device, queue: queue) { scale, _ in .points(pane.currentFont, scale: scale) }
    }

    convenience init(device: any MTLDevice, physicalData: Data, points: CGFloat,
                     features: FontFeatureSetting = .init(),
                     styles: @escaping @Sendable () -> PhysicalFont.Styles = { .init() }, pane: Pane? = nil) throws {
        try self.init(device: device, raster: Self.physicalRaster(physicalData: physicalData, points: points,
                                                                  features: features, styles: styles, pane: pane))
    }

    convenience init(device: any MTLDevice, physicalData: Data, points: CGFloat, settings: PaneFontFeatures?,
                     styles: PhysicalFont.Styles, pane: Pane, queue: any MTLCommandQueue) throws {
        try self.init(device: device, queue: queue,
                      raster: Self.physicalRaster(physicalData: physicalData, points: points, initial: settings,
                                                  styles: { styles }, pane: pane))
    }

    static func physicalRaster(physicalData: Data, points: CGFloat, features: FontFeatureSetting = .init(),
                               styles: @escaping @Sendable () -> PhysicalFont.Styles = { .init() },
                               pane: Pane? = nil) throws -> @Sendable (Int, GlyphRaster?) throws -> GlyphRaster {
        try physicalRaster(physicalData: physicalData, points: points, initial: PaneFontFeatures(features),
                           styles: styles, pane: pane)
    }

    private static func physicalRaster(physicalData: Data, points: CGFloat, initial: PaneFontFeatures?,
                                       styles: @escaping @Sendable () -> PhysicalFont.Styles,
                                       pane: Pane?) -> @Sendable (Int, GlyphRaster?) throws -> GlyphRaster {
        return { scale, previous in
            let settings = pane?.currentFont.features ?? initial
            let current = styles()
            if case .physical(let face) = previous, face.displayScale == scale,
               face.settings == settings, face.styles == current {
                return .physical(face)
            }
            return .physical(try PhysicalFont(data: physicalData, points: points, scale: scale,
                                             settings: settings, styles: current))
        }
    }

    private init(device: any MTLDevice, queue: (any MTLCommandQueue)? = nil,
                 raster: @escaping @Sendable (Int, GlyphRaster?) throws -> GlyphRaster) throws {
        guard let queue = queue ?? device.makeCommandQueue() else { throw VTError.host("Missing Metal queue") }
        self.queue = queue
        self.raster = raster
    }

    func submit(_ frame: FrameModel, scale: Int, effects: PaneEffects? = nil,
                output: FrameDestination,
                complete: @escaping RenderWorker.Completion) throws {
        guard let commands = queue.makeCommandBuffer() else { throw VTError.host("Missing Metal command buffer") }
        let ticket = try store.encode { current in
            guard scale == 1 || scale == 2, frame.cols > 0, frame.rows > 0 else {
                throw VTError.host("Unsupported frame geometry")
            }
            let mode = try raster(scale, current?.raster)
            try mode.validate(frame)
            let (width, height) = frame.pixels(mode.scale)
            let reuseAtlas = current?.raster == mode
            let sameSize = current?.target.width == width && current?.target.height == height
            if !reuseAtlas || !sameSize {
                let target: any MTLTexture
                if sameSize, let existing = current?.target {
                    target = existing
                } else {
                    target = try makeTarget(width: width, height: height)
                }
                let pass = try current?.pass ?? GlyphPass(device: queue.device)
                let atlas: MetalGlyphAtlas
                if reuseAtlas, let existing = current?.atlas {
                    atlas = existing
                } else {
                    atlas = try MetalGlyphAtlas(device: queue.device, raster: mode)
                }
                current = Backing(raster: mode, atlas: atlas, pass: pass, target: target)
            }
            guard var backing = current else { throw VTError.host("Missing frame backing") }
            // A shader reads the finished cells, so its result reaches the screen in a pass of its own.
            let screen = effects?.shaders.isEmpty ?? true ? output.screen : nil
            backing.previous = try backing.pass.encode(frame, atlas: backing.atlas, into: backing.target, screen: screen,
                                                       commands: commands, previous: backing.previous)
            let shaded = try effects?.draw(frame, cursor: backing.previous?.layout.cursor, cells: backing.target,
                                          targets: &backing.shaderTargets, commands: commands,
                                          now: DispatchTime.now().uptimeNanoseconds)
            let shown = shaded ?? backing.target
            try output.show(screen != nil && shown === backing.target ? nil : shown, commands)
            current = backing
        }
        commands.addCompletedHandler { [store] buffer in
            let success = buffer.status == .completed
            guard store.finish(ticket, success: success) else { return }
            complete(success ? nil : DrawFailure(reason: buffer.error))
        }
        commands.commit()
    }

    private func makeTarget(width: Int, height: Int) throws -> any MTLTexture {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: width,
                                                                  height: height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead]
        descriptor.storageMode = .private
        guard let target = queue.device.makeTexture(descriptor: descriptor) else { throw VTError.host("Missing backing texture") }
        return target
    }
}
