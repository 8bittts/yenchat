import AppKit
import Metal
@testable import YenVT

/// Takes the picture of a frame, as a test does that needs no screen.
typealias FrameClosure = (any MTLTexture, any MTLCommandBuffer) throws -> Void
typealias FrameClosures = @MainActor (CAMetalLayer) throws -> @Sendable () -> FrameClosure?

extension FrameDestination {
    init(_ take: @escaping FrameClosure) { self.init(screen: nil) { try take($0!, $1) } }
}

extension PaneView {
    func showSurface(device: any MTLDevice, scale: Int, link: PaneScreen.Link? = nil,
                     destination: @escaping FrameClosures) throws {
        try showSurface(device: device, scale: scale, link: link, destination: { layer in
            let acquire = try destination(layer)
            return { acquire().map { FrameDestination($0) } }
        } as PaneScreen.Destination)
    }
}

extension GlyphPresenter {
    func submit(_ frame: FrameModel, scale: Int, effects: PaneEffects? = nil, output: @escaping FrameClosure,
                complete: @escaping RenderWorker.Completion) throws {
        try submit(frame, scale: scale, effects: effects, output: FrameDestination(output), complete: complete)
    }
}
