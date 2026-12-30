import AppKit
import GhosttyVt

@MainActor
public final class PaneView: NSView {
    public let pane: Pane
    /// Errors from forwarded events, for the host to surface.
    public var onError: ((Error) -> Void)?
    /// Physical pixels of a new cell size.
    var onCell: ((UInt32, UInt32) -> Void)?
    /// False after a failed GPU frame, true after the next good one.
    var onHealth: ((Bool) -> Void)?
    private var healthy = true {
        didSet { if healthy != oldValue { onHealth?(healthy) } }
    }
    private let output: MetalPaneOutput
    private(set) var surface: PaneSurface?
    private let screenLayer = PaneLayer()
    private let pipelines = MetalDrawable.Pipelines()
    private var display: PaneScreen?
    /// Every surface of the layer uses it, because Metal keeps the order of frames only in one queue.
    private var queue: (any MTLCommandQueue)?
    var shaderCompiler: PaneEffects.Compile = PaneEffects.pipelines
    private(set) lazy var effects = PaneEffects(compile: shaderCompiler, ready: { [display = pane.display] in
        display.request()
    }) { [weak self] error in
        DispatchQueue.main.async { [weak self] in self?.onError?(error) }
    }
    typealias PhysicalFace = (data: Data, points: CGFloat, font: PhysicalFont, insets: NSEdgeInsets,
                               balance: PhysicalViewGeometry.Balance)
    private(set) var physical: PhysicalFace?
    private(set) var projection: PhysicalViewGeometry?
    private(set) var deferredScale: Int?
    /// The surface on screen still draws the face before the last change.
    private var newFace = false
    private var releaseWorker: (id: UUID, worker: RenderWorker)?
    private var retry: Task<Void, Never>?

    convenience init(pane: Pane, initial: PhysicalPaneLayout) {
        self.init(pane: pane)
        super.setFrameSize(initial.size)
        physical = (initial.data, initial.points, initial.font, initial.insets, initial.balance)
        projection = initial.geometry
    }

    public convenience init(pane: Pane, physicalData: Data, points: CGFloat, scale: Int,
                            size: CGSize, insets: NSEdgeInsets = .init()) throws {
        try self.init(pane: pane, physicalData: physicalData, points: points, scale: scale,
                      size: size, insets: insets, settings: .init())
    }

    convenience init(pane: Pane, physicalData: Data, points: CGFloat, scale: Int, size: CGSize,
                     insets: NSEdgeInsets = .init(), settings: PhysicalPaneSettings) throws {
        let font = try settings.measure(data: physicalData, points: points, scale: scale)
        self.init(pane: pane)
        super.setFrameSize(size)
        physical = (physicalData, points, font, insets, .false)
        try fitPhysical(scale: scale)
    }

    public init(pane: Pane) {
        self.pane = pane
        output = MetalPaneOutput(request: pane.display.resume)
        let g = pane.geometry
        super.init(frame: NSRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels)))
        wantsLayer = true
        // The view is flipped, so the bottom of the layer's coordinates is its visible top.
        screenLayer.contentsGravity = .bottomLeft
        screenLayer.isOpaque = false
        screenLayer.colorspace = paint.colorSpace
        pane.repeatClickInterval = NSEvent.doubleClickInterval
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) { nil }

    public override var isFlipped: Bool { true }

    var paint: PaintSettings {
        get { pane.core.perform { _ in pane.core.paint } }
        set {
            pane.core.perform { _ in pane.core.paint = newValue }
            screenLayer.colorspace = newValue.colorSpace
            pane.display.request()
        }
    }

    // MARK: Size

    public override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        if physical != nil { return reconcileSurface() }
        let g = pane.geometry
        let cols = UInt16(clamping: max(1, Int(newSize.width) / Int(max(g.cellWidth, 1))))
        let rows = UInt16(clamping: max(1, Int(newSize.height) / Int(max(g.cellHeight, 1))))
        if cols != g.cols || rows != g.rows {
            forward { try pane.resize(cols: cols, rows: rows) }
        }
        reconcileSurface()
    }

    public override func setBoundsOrigin(_ newOrigin: NSPoint) {
        super.setBoundsOrigin(newOrigin)
        if physical != nil { reconcileSurface() }
    }

    public override func translateOrigin(to translation: NSPoint) {
        super.translateOrigin(to: translation)
        if physical != nil { reconcileSurface() }
    }

    func resizePhysical(columns: UInt16, rows: UInt16) -> Bool {
        guard columns > 0, rows > 0, let current = physical else { return false }
        do {
            let face = try measured(current, scale: display?.scale ?? deferredScale ?? current.font.displayScale)
            let scale = CGFloat(face.font.displayScale)
            let inset = PhysicalViewGeometry.padding(face.insets, scale: face.font.displayScale)
            let size = CGSize(
                width: CGFloat(columns) * CGFloat(face.font.width) / scale + (inset.left + inset.right),
                height: CGFloat(rows) * CGFloat(face.font.height) / scale + (inset.top + inset.bottom))
            let rect = CGRect(origin: bounds.origin, size: size)
            guard var next = try PhysicalViewGeometry.fitting(bounds: rect, insets: inset, balance: face.balance,
                                                                font: face.font),
                  next.grid.cols == columns, next.grid.rows == rows, try next.commit(to: pane) else { return false }
            super.setFrameSize(size)
            installFit(next, face: face)
            reconcileSurface()
            return true
        } catch {
            onError?(error)
            return false
        }
    }

    /// Replace the face and the padding. A face that cannot draw leaves the pane as it was.
    func apply(data: Data, points: CGFloat, settings: PhysicalPaneSettings, insets: NSEdgeInsets,
               balance: PhysicalViewGeometry.Balance) throws {
        guard let current = physical else { return }
        let font = try settings.measure(data: data, points: points, scale: current.font.displayScale)
        if font == current.font && data == current.data && balance == current.balance
            && NSEdgeInsetsEqual(insets, current.insets) { return }
        physical = (data, points, font, insets, balance)
        newFace = true
        try updateFit()
    }

    private func measured(_ current: PhysicalFace, scale: Int) throws -> PhysicalFace {
        guard current.font.displayScale != scale else { return current }
        var face = current
        face.font = try PhysicalFont(data: face.data, points: face.points, scale: scale,
                                     settings: current.font.settings, styles: current.font.styles)
        return face
    }

    func fitPhysical(scale: Int) throws {
        guard let current = physical else { return }
        let face = try measured(current, scale: scale)
        guard var next = try PhysicalViewGeometry.fitting(bounds: bounds, insets: face.insets, balance: face.balance,
                                                                font: face.font) else {
            deferredScale = nil
            physical = face
            projection = nil
            return collapseSurface()
        }
        guard try next.commit(to: pane) else {
            // A live frame can still match the old grid when only the content origin changed.
            deferredScale = scale
            pane.display.request()
            return
        }
        installFit(next, face: face)
    }

    private func installFit(_ next: PhysicalViewGeometry, face: PhysicalFace) {
        deferredScale = nil
        let grid = projection?.grid
        defer {
            if grid?.cellWidth != next.grid.cellWidth || grid?.cellHeight != next.grid.cellHeight {
                onCell?(next.grid.cellWidth, next.grid.cellHeight)
            }
        }
        physical = face
        projection = next
    }

    func failed(_ error: Error) {
        if error is DrawFailure { healthy = false }
        onError?(error)
    }

    /// The worker draws only live frames, so a deferred layout can go on.
    func completed(success: Bool) {
        if deferredScale != nil { reconcileSurface() }
        if success { healthy = true }
    }

    public override func viewWillMove(toWindow newWindow: NSWindow?) {
        NotificationCenter.default.removeObserver(self, name: NSWindow.didChangeOcclusionStateNotification, object: window)
        display = nil
        hideSurface()
        super.viewWillMove(toWindow: newWindow)
    }

    public override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {
            NotificationCenter.default.addObserver(self, selector: #selector(occlusionChanged(_:)),
                name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        updateSurface()
    }

    public override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        updateSurface()
    }

    public override func viewDidHide() {
        super.viewDidHide()
        hideSurface()
    }

    public override func viewDidUnhide() {
        super.viewDidUnhide()
        reconcileSurface()
    }

    @objc private func occlusionChanged(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        updateSurface()
    }

    private func updateSurface() {
        guard let window, window.occlusionState.contains(.visible) else {
            display = nil
            return hideSurface()
        }
        if let display, CGFloat(display.scale) == window.backingScaleFactor {
            return reconcileSurface()
        }
        if physical == nil {
            display = nil
            hideSurface()
        }
        forward {
            guard let device = MTLCreateSystemDefaultDevice(), let scale = Int(exactly: window.backingScaleFactor) else {
                throw VTError.host("No supported pane display")
            }
            try showSurface(device: device, scale: scale) { [pipelines] layer in
                let drawable = try MetalDrawable(device: device, layer: layer, pipelines: pipelines)
                return drawable.acquire
            }
        }
    }

    func showSurface(device: any MTLDevice, scale: Int, link: PaneScreen.Link? = nil,
                     destination: @escaping PaneScreen.Destination) throws {
        guard scale == 1 || scale == 2 else { throw VTError.host("Unsupported pane display") }
        if physical == nil { hideSurface() }
        display = PaneScreen(device: device, scale: scale, destination: destination, link: link)
        try updateFit()
    }

    func reconcileSurface() {
        forward { try updateFit() }
    }

    private func updateFit() throws {
        // A fit that fails leaves no worker, so the last frame is all that a visible pane has.
        if display != nil, bounds.width > 0, bounds.height > 0, !isHiddenOrHasHiddenAncestor { screenLayer.show(true) }
        do {
            if let physical { try fitPhysical(scale: display?.scale ?? deferredScale ?? physical.font.displayScale) }
            try installSurface()
        } catch {
            // A quiet pane may have no worker or layout event to retry a transient failure.
            if display != nil && retry == nil {
                retry = Task { @MainActor [weak self] in
                    guard !Task.isCancelled else { return }
                    self?.reconcileSurface()
                    self?.retry = nil
                }
            }
            throw error
        }
    }

    private func waitForRelease() {
        guard surface == nil, releaseWorker == nil else { return }
        // A collapsed pane has no drawable worker to observe release or the hold deadline.
        let id = UUID()
        let worker = RenderWorker(pane: pane, requestDisplay: { [weak self] in
            // The release observer has no display link to service a capture retry.
            DispatchQueue.main.async { [weak self] in
                guard let current = self?.releaseWorker, current.id == id else { return }
                _ = current.worker.offer()
            }
        }, failed: { [weak self] error in
            DispatchQueue.main.async { [weak self] in
                guard self?.releaseWorker?.id == id else { return }
                self?.onError?(error)
            }
        }, draw: { [weak self] _, complete in
            DispatchQueue.main.async { [weak self] in
                guard let self, releaseWorker?.id == id else { return }
                stopWaiting()
                reconcileSurface()
            }
            complete(nil)
        })
        releaseWorker = (id, worker)
    }

    private func stopWaiting() {
        releaseWorker?.worker.stop()
        releaseWorker = nil
    }

    private func installSurface() throws {
        guard bounds.width > 0, bounds.height > 0 else { return collapseSurface() }
        guard let layer, let display, !isHiddenOrHasHiddenAncestor else { return hideSurface() }
        guard deferredScale == nil else { return waitForRelease() }
        stopWaiting()
        guard physical == nil || projection != nil else { return collapseSurface() }
        let moved = surface?.projection?.layerFrame != projection?.layerFrame
            || surface?.projection?.canvas != projection?.canvas
            || surface?.projection?.scale != projection?.scale || newFace
        guard let geometry = PaneSurface.replacement(for: surface?.geometry, in: pane, moved: moved) else {
            // A hold can begin between committing the fit and replacing the layer.
            if moved { deferredScale = display.scale }
            return
        }
        if let projection, projection.grid != geometry { return }
        if let surface, surface.device === display.device, !newFace {
            try surface.install(geometry, projection: projection, screen: display)
        } else {
            surface?.stop()
            surface = nil
            if queue?.device !== display.device { queue = display.device.makeCommandQueue() }
            guard let queue else { throw VTError.host("Missing Metal queue") }
            surface = try PaneSurface(view: self, layer: screenLayer, screen: display, geometry: geometry, output: output,
                                      queue: queue)
        }
        newFace = false
        guard screenLayer.superlayer == nil else { return }
        layer.addSublayer(screenLayer)
    }

    /// No cell fits, so the last frame has no place either.
    private func collapseSurface() {
        hideSurface()
        screenLayer.removeFromSuperlayer()
    }

    private func hideSurface() {
        retry?.cancel()
        retry = nil
        stopWaiting()
        surface?.stop()
        surface = nil
        screenLayer.show(false)
    }

    /// `shaders` is the result of `CustomShaders.load`.
    func setShaders(_ shaders: [String], animation: PaneEffects.Animation) {
        effects.setShaders(shaders, animation: animation)
        pane.display.request()
    }

    func displayTick() {
        surface?.tick()
    }

    private func forward(_ body: () throws -> Void) {
        do { try body() } catch { onError?(error) }
    }
}
