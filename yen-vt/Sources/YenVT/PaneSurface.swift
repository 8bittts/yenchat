import AppKit
import Metal
import Synchronization

@MainActor
struct PaneScreen {
    typealias Destination = @MainActor (CAMetalLayer) throws -> MetalPaneOutput.Acquire
    typealias Link = @MainActor (Any, Selector) -> CADisplayLink
    let device: any MTLDevice
    let scale: Int
    let destination: Destination
    /// Nil follows the view's display.
    var link: Link?
}

/// Draws one pane while it is visible. A resize keeps the worker, the glyphs and the layer.
@MainActor
final class PaneSurface {
    private struct Installed: Sendable {
        let geometry: Geometry
        let projection: PhysicalViewGeometry?
        let draw: RenderWorker.Draw
    }

    private(set) var geometry: Geometry
    private(set) var projection: PhysicalViewGeometry?
    let device: any MTLDevice
    let presenter: GlyphPresenter
    private let layer: CAMetalLayer
    private let output: MetalPaneOutput
    private let installed = Mutex<Installed?>(nil)
    private var worker: RenderWorker?
    private var link: CADisplayLink?

    init(view: PaneView, layer: CAMetalLayer, screen: PaneScreen, geometry: Geometry, output: MetalPaneOutput) throws {
        self.layer = layer
        self.output = output
        self.geometry = geometry
        device = screen.device
        let pane = view.pane
        if let face = view.physical {
            presenter = try GlyphPresenter(device: device, physicalData: face.data, points: face.points,
                                           settings: face.font.settings, styles: face.font.styles, pane: pane)
        } else {
            presenter = try GlyphPresenter(device: device, pane: pane)
        }
        if layer.device !== device {
            layer.device = device
            layer.pixelFormat = .bgra8Unorm
        }
        try install(geometry, projection: view.projection, screen: screen)
        if let make = screen.link ?? (view.window == nil ? nil : { view.displayLink(target: $0, selector: $1) }) {
            let clock = make(Tick(view: view), #selector(Tick.fire))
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
            guard let current = self?.installed.withLock({ $0 }), PaneSurface.accepts(frame, for: current.geometry) else {
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.reconcileSurface()
                }
                return complete(nil)
            }
            try current.draw(frame) { [weak self, weak view] error in
                let success = error == nil
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.completed(frame, projection: current.projection, success: success)
                }
                complete(error)
            }
        })
    }

    /// Fit the layer to another grid. Its contents stay until the next frame replaces them.
    func install(_ g: Geometry, projection: PhysicalViewGeometry?, screen: PaneScreen) throws {
        if let projection, projection.grid != g || projection.scale != screen.scale {
            throw VTError.host("Stale physical surface")
        }
        let acquire = try screen.destination(layer)
        // A frame of the old grid must not take a drawable of the new size.
        installed.withLock { $0 = nil }
        output.hide()
        let factor = projection == nil ? screen.scale : 1
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.contentsScale = CGFloat(screen.scale)
        layer.frame = projection?.layerFrame ?? CGRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels))
        layer.drawableSize = CGSize(width: Int(g.widthPixels) * factor, height: Int(g.heightPixels) * factor)
        CATransaction.commit()
        geometry = g
        self.projection = projection
        // `show` asks the worker for a frame, which must wait for the new entry.
        installed.withLock {
            $0 = Installed(geometry: g, projection: projection,
                           draw: output.show(presenter: presenter, scale: screen.scale, acquire: acquire))
        }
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
        installed.withLock { $0 = nil }
        output.hide()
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
