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
    let layer = CAMetalLayer()
    private let output: MetalPaneOutput
    private var worker: RenderWorker?
    private var link: CADisplayLink?

    init(view: PaneView, host: CALayer, screen: PaneScreen, geometry g: Geometry, output: MetalPaneOutput) throws {
        self.output = output
        self.geometry = g
        let pane = view.pane
        let scale = screen.scale
        let device = screen.device
        layer.device = device
        layer.pixelFormat = .bgra8Unorm
        layer.contentsScale = CGFloat(scale)
        layer.frame = CGRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels))
        layer.drawableSize = CGSize(width: Int(g.widthPixels) * scale, height: Int(g.heightPixels) * scale)
        let presenter = try GlyphPresenter(device: device, font: pane.configuration.font)
        let acquire = try screen.destination(layer)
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
            guard frame.cols == g.cols && frame.rows == g.rows else {
                DispatchQueue.main.async { [weak self, weak view] in
                    guard self?.worker != nil else { return }
                    view?.reconcileSurface()
                }
                return complete(nil)
            }
            let cursor = frame.cursor
            try draw(frame) { [weak self, weak view] error in
                if error == nil {
                    DispatchQueue.main.async { [weak self, weak view] in
                        guard self?.worker != nil else { return }
                        view?.lastCursor = cursor.map { (x: $0.x, y: $0.y) }
                    }
                }
                complete(error)
            }
        })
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
