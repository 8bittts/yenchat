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

    private struct Finished: Sendable {
        let frame: FrameModel
        let projection: PhysicalViewGeometry?
        let success: Bool
    }

    private(set) var geometry: Geometry
    private(set) var projection: PhysicalViewGeometry?
    private let effects: PaneEffects
    let device: any MTLDevice
    let presenter: GlyphPresenter
    private let layer: CAMetalLayer
    private let output: MetalPaneOutput
    private let installed = Mutex<Installed?>(nil)
    private let finished = Mutex<Finished?>(nil)
    private var worker: RenderWorker?
    private var clock: DisplayClock?
    private(set) var reports = 0

    init(view: PaneView, layer: CAMetalLayer, screen: PaneScreen, geometry: Geometry, output: MetalPaneOutput,
         queue: any MTLCommandQueue) throws {
        self.layer = layer
        self.output = output
        self.geometry = geometry
        device = screen.device
        effects = view.effects
        let pane = view.pane
        if let face = view.physical {
            presenter = try GlyphPresenter(device: device, physicalData: face.data, points: face.points,
                                           settings: face.font.settings, styles: face.font.styles, pane: pane, queue: queue)
        } else {
            presenter = try GlyphPresenter(device: device, pane: pane, queue: queue)
        }
        if layer.device !== device {
            layer.device = device
            layer.pixelFormat = .bgra8Unorm
        }
        try install(geometry, projection: view.projection, screen: screen)
        layer.displaySyncEnabled = pane.vsync
        var link = screen.link
        if link == nil, view.window != nil { link = { view.displayLink(target: $0, selector: $1) } }
        if pane.vsync, let link {
            clock = DisplayClock(link) { [display = pane.display] in display.tick() }
        }
        worker = RenderWorker(pane: pane, requestDisplay: { [clock, vsync = pane.vsync, display = pane.display] in
            if vsync { clock?.resume() } else { display.tick() }
        }, failed: { [weak self, weak view] error in
            DispatchQueue.main.async { [weak self, weak view] in
                guard self?.worker != nil else { return }
                view?.failed(error)
            }
        }, draw: { [weak self, weak view, effects] frame, complete in
            guard let current = self?.installed.withLock({ $0 }), PaneSurface.accepts(frame, for: current.geometry) else {
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.reconcileSurface()
                }
                return complete(nil)
            }
            var frame = frame
            if let projection = current.projection { frame.margins = projection.margins }
            try current.draw(frame) { [weak self, weak view, frame] error in
                let success = error == nil
                if success, effects.animates(focused: frame.focused) { pane.display.animate(paced: pane.vsync) }
                self?.report(Finished(frame: frame, projection: current.projection, success: success), to: view)
                complete(error)
            }
        })
    }

    /// The main thread can be busy for long, and a frame is a copy of the screen, so only the newest one waits.
    nonisolated private func report(_ next: Finished, to view: PaneView?) {
        let waiting = finished.withLock { last in
            defer { last = next }
            return last != nil
        }
        guard !waiting else { return }
        DispatchQueue.main.async { [weak self, weak view] in
            guard let self, let last = finished.withLock({ $0.take() }), worker != nil else { return }
            reports += 1
            view?.completed(last.frame, projection: last.projection, success: last.success)
        }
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
        let margins = projection?.margins ?? Margins()
        layer.frame = projection?.canvas ?? CGRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels))
        layer.drawableSize = CGSize(width: Int(g.widthPixels) * factor + margins.left + margins.right,
                                    height: Int(g.heightPixels) * factor + margins.top + margins.bottom)
        CATransaction.commit()
        geometry = g
        self.projection = projection
        // `show` asks the worker for a frame, which must wait for the new entry.
        installed.withLock {
            $0 = Installed(geometry: g, projection: projection,
                           draw: output.show(presenter: presenter, scale: screen.scale, effects: effects, acquire: acquire))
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
        _ = worker?.offer()
    }

    func stop() {
        worker?.stop()
        worker = nil
        clock?.stop()
        clock = nil
        installed.withLock { $0 = nil }
        output.hide()
    }

    isolated deinit {
        if worker != nil { stop() }
    }
}
