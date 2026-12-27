import AppKit
import Metal

@MainActor
struct PaneScreen {
    typealias Destination = @MainActor (CAMetalLayer) throws -> MetalPaneOutput.Acquire
    let device: any MTLDevice
    let scale: Int
    let destination: Destination
}

@MainActor
final class PaneSurface {
    let geometry: Geometry
    let projection: PhysicalViewGeometry?
    let layer = CAMetalLayer()
    private let output: MetalPaneOutput
    private var worker: RenderWorker?
    private var link: CADisplayLink?

    init(view: PaneView, host: CALayer, screen: PaneScreen, geometry g: Geometry,
         output: MetalPaneOutput, replacing previous: PaneSurface?) throws {
        self.output = output
        self.geometry = g
        let pane = view.pane
        let scale = screen.scale
        let device = screen.device
        layer.device = device
        layer.pixelFormat = .bgra8Unorm
        layer.contentsScale = CGFloat(scale)
        let projection = view.projection
        self.projection = projection
        let presenter: GlyphPresenter
        if let face = view.physical {
            guard let projection, projection.grid == g, projection.scale == scale else {
                throw VTError.host("Stale physical surface")
            }
            layer.frame = projection.layerFrame
            layer.drawableSize = projection.drawableSize
            presenter = try GlyphPresenter(device: device, physicalData: face.data, points: face.points,
                                           settings: face.font.settings, styles: face.font.styles, pane: pane)
        } else {
            layer.frame = CGRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels))
            layer.drawableSize = CGSize(width: Int(g.widthPixels) * scale, height: Int(g.heightPixels) * scale)
            presenter = try GlyphPresenter(device: device, pane: pane)
        }
        let acquire = try screen.destination(layer)
        // Keep the last complete layer until the replacement can submit a frame.
        previous?.stop()
        host.contents = nil
        host.addSublayer(layer)
        let draw = output.show(presenter: presenter, scale: scale, acquire: acquire)
        if view.window != nil {
            let clock = view.displayLink(target: Tick(view: view), selector: #selector(Tick.fire))
            clock.isPaused = true
            clock.add(to: .main, forMode: .common)
            link = clock
        }
        worker = RenderWorker(pane: pane, requestDisplay: { [weak self] in
            DispatchQueue.main.async { [weak self] in self?.link?.isPaused = false }
        }, failed: { [weak self, weak view] error in
            DispatchQueue.main.async { [weak self, weak view] in
                guard self?.worker != nil else { return }
                view?.onError?(error)
            }
        }, draw: { [weak self, weak view] frame, complete in
            guard PaneSurface.accepts(frame, for: g) else {
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.reconcileSurface()
                }
                return complete(nil)
            }
            try draw(frame) { [weak self, weak view] error in
                let success = error == nil
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.completed(frame, projection: projection, success: success)
                }
                complete(error)
            }
        })
    }

    nonisolated static func accepts(_ frame: FrameModel, for g: Geometry) -> Bool {
        frame.geometryRevision == g.revision && frame.cols == g.cols && frame.rows == g.rows
            && frame.cellWidth == g.cellWidth && frame.cellHeight == g.cellHeight
    }

    nonisolated static func replacement(for installed: Geometry?, in pane: Pane, moved: Bool = false) -> Geometry? {
        pane.core.perform { _ in
            let geometry = pane.core.geometry
            guard moved || installed != geometry else { return nil }
            // The worker skips held frames. Keep the last layer until a live frame requests replacement.
            if installed != nil && pane.renderHoldActive { return nil }
            return geometry
        }
    }

    func tick() {
        link?.isPaused = true
        _ = worker?.offer()
    }

    func stop() {
        worker?.stop()
        worker = nil
        link?.invalidate()
        link = nil
        output.hide()
        layer.removeFromSuperlayer()
    }

    isolated deinit {
        if worker != nil { stop() }
    }

    // The run loop keeps the display link and its target alive.
    private final class Tick: NSObject {
        weak var view: PaneView?
        init(view: PaneView) { self.view = view }
        @MainActor @objc func fire(_ sender: CADisplayLink) { view?.displayTick() }
    }
}
