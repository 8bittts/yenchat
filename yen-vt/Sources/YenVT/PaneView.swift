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
    private var pressedButtons = 0
    private var hostActive: Bool?
    private var firstResponder = false
    private var inputInvalidated = false
    // Releases may cross focus changes. Repeats belong to the original focus interval.
    private var focusGeneration: UInt64 = 0
    private var sentKeys: [UInt16: (generation: UInt64, command: Bool)] = [:]
    private var acceptsKeyboard: Bool {
        !inputInvalidated && (hostActive == nil || (hostActive == true && firstResponder))
    }
    private var sentLeftPress = false
    private let output: MetalPaneOutput
    private(set) var surface: PaneSurface?
    private let screenLayer = CAMetalLayer()
    private let pipelines = MetalDrawable.Pipelines()
    private var display: PaneScreen?
    /// Every surface of the layer uses it, because Metal keeps the order of frames only in one queue.
    private var queue: (any MTLCommandQueue)?
    private(set) lazy var effects = PaneEffects { [weak self] error in
        DispatchQueue.main.async { [weak self] in self?.onError?(error) }
    }
    /// Input-method state: the marked text and its selection.
    var markedText: String?
    var markedSelection = NSRange(location: NSNotFound, length: 0)
    /// Text the input context committed during the current keyDown.
    private var interpretation: (generation: UInt64, commits: [String])?
    private var acceptsIME: Bool {
        acceptsKeyboard && (interpretation == nil || interpretation?.generation == focusGeneration)
    }
    /// The cursor cell of the last refresh, for the candidate window.
    var lastCursor: (x: Int, y: Int)?

    typealias PhysicalFace = (data: Data, points: CGFloat, font: PhysicalFont, insets: NSEdgeInsets,
                               balance: PhysicalViewGeometry.Balance)
    private(set) var physical: PhysicalFace?
    private(set) var projection: PhysicalViewGeometry?
    private var cursorGeometry: Geometry?
    private var deferredScale: Int?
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

    public override var acceptsFirstResponder: Bool { !inputInvalidated }
    public override var isFlipped: Bool { true }

    var paint: PaintSettings {
        get { pane.core.perform { _ in pane.core.paint } }
        set {
            pane.core.perform { _ in pane.core.paint = newValue }
            screenLayer.colorspace = newValue.colorSpace
            pane.display.request()
        }
    }

    /// The offscreen reference and input method tests use the bitmap drawer.
    @discardableResult
    public func refresh() throws -> FrameModel {
        let scale = window?.backingScaleFactor ?? 1
        var frame = try pane.capture()
        frame.preedit = markedText ?? frame.preedit
        if physical != nil {
            // The reference bitmap drawer assumes point cells.
            pane.display.request()
            return frame
        }
        let bitmap = try pane.draw(frame, scale: scale)
        completed(frame, projection: nil, success: true)
        if surface == nil {
            layer?.contentsScale = scale
            layer?.contents = bitmap.image()
        }
        return frame
    }

    // MARK: Keys

    /// The input context sees the key first; text it commits becomes the
    /// key's text, and a key it takes into marked text is sent as composing,
    /// which the encoder turns into no bytes. With no input context (no
    /// window) the key goes straight to the encoder.
    public override func keyDown(with event: NSEvent) {
        routeKey(event) { _ = inputContext?.handleEvent(event) }
    }

    func routeKey(_ event: NSEvent, interpret: () -> Void) {
        guard acceptsKeyboard else { return }
        let generation = focusGeneration
        if hostActive != nil {
            if event.isARepeat {
                guard sentKeys[event.keyCode]?.generation == generation else { return }
            } else {
                // A peer may have received the previous release for this key.
                sentKeys[event.keyCode] = nil
            }
        }
        let wasComposing = hasMarkedText()
        let previous = interpretation
        interpretation = (generation, [])
        defer { interpretation = previous }
        interpret()
        guard acceptsKeyboard, generation == focusGeneration else { return }
        let committed = interpretation?.commits ?? []
        var key = KeyMap.input(event)
        func send() {
            forward {
                let bytes = try pane.send(key: key)
                if hostActive != nil && !event.isARepeat && !bytes.isEmpty {
                    sentKeys[event.keyCode] = (generation, event.modifierFlags.contains(.command))
                }
            }
        }
        if !committed.isEmpty {
            for text in committed {
                guard generation == focusGeneration else { return }
                key.text = text
                send()
            }
            return
        }
        key.composing = wasComposing || hasMarkedText()
        send()
    }

    func commandWasSent(_ code: UInt16) -> Bool { sentKeys[code]?.command == true }
    func discardKey(_ code: UInt16) { sentKeys[code] = nil }
    func discardKeys() { sentKeys.removeAll() }

    public override func keyUp(with event: NSEvent) {
        guard !inputInvalidated, hostActive == nil || sentKeys.removeValue(forKey: event.keyCode) != nil else { return }
        forward { try pane.send(key: KeyMap.input(event)) }
    }

    // MARK: Mouse: reported to the program when it asked, else a selection

    public override func mouseDown(with event: NSEvent) { pointer(event, .press, button: 1) }
    public override func mouseUp(with event: NSEvent) { pointer(event, .release, button: 1) }
    public override func mouseDragged(with event: NSEvent) { pointer(event, .motion, button: 1) }
    public override func rightMouseDown(with event: NSEvent) { pointer(event, .press, button: 2) }
    public override func rightMouseUp(with event: NSEvent) { pointer(event, .release, button: 2) }

    private var inputProjection: PhysicalViewGeometry? {
        guard let projection else { return nil }
        // Setup can fail after the PTY resized, while the old layer is still visible.
        if let installed = surface?.projection,
           installed.grid != projection.grid || installed.layerFrame != projection.layerFrame
            || installed.scale != projection.scale { return nil }
        return projection
    }

    private func pointer(_ event: NSEvent, _ action: MouseInput.Action, button: UInt32) {
        guard !inputInvalidated else { return }
        let projection = inputProjection
        if button == 1, hostActive != nil {
            // A press that activated this split cannot start a drag or end a click in the child.
            if action == .press { sentLeftPress = pane.isFocused && (physical == nil || projection != nil) }
            guard sentLeftPress else { return }
            if action == .release { sentLeftPress = false }
        }
        if action == .release { pressedButtons = max(0, pressedButtons - 1) }
        guard physical == nil || projection != nil else { return }
        let p = convert(event.locationInWindow, from: nil)
        if action == .press { pressedButtons += 1 }
        let flags = event.modifierFlags
        let mods = KeyMap.mods(flags)
        let time = UInt64(event.timestamp * 1_000_000_000)
        let down = pressedButtons > 0
        let pane = pane
        forward {
            try pane.core.perform { _ in
                if let projection, projection.grid != pane.core.geometry { return }
                let tracking = try pane.input.tracksMouse()
                if tracking && !flags.contains(.shift) {
                    let xy = try projection?.mousePoint(p) ?? (x: Float(p.x), y: Float(p.y))
                    try pane.send(mouse: MouseInput(action: action, button: button, mods: mods,
                                                    x: xy.x, y: xy.y, anyButtonPressed: down))
                    return
                }
                guard button == 1 else { return }
                let kind: GestureKind = action == .press ? .press : action == .release ? .release : .drag
                let xy = try projection?.selectionPoint(p) ?? p
                try pane.selectionGesture(kind, x: xy.x, y: xy.y, timeNs: time)
            }
        }
    }

    // MARK: Focus

    func manageFocus(_ report: @escaping () -> Void) {
        guard !inputInvalidated, hostActive == nil else { return }
        onError = { _ in report() }
        hostActive = false
        updateFocus(false)
    }

    func updateFocus(_ active: Bool) {
        guard !inputInvalidated, hostActive != nil else { return }
        hostActive = active
        let desired = active && firstResponder
        guard desired != pane.isFocused else { return }
        forward { try pane.focus(desired) }
        if !desired { endInputInterval() }
    }

    private func endInputInterval() {
        focusGeneration &+= 1
        guard hasMarkedText() else { return }
        clearMarkedText()
        inputContext?.discardMarkedText()
    }

    private func detachInput() {
        firstResponder = false
        discardKeys()
        sentLeftPress = false
        pressedButtons = 0
        if pane.isFocused { forward { try pane.focus(false) } }
        endInputInterval()
    }

    func invalidateInput() {
        guard !inputInvalidated else { return }
        inputInvalidated = true
        onError = nil
        detachInput()
    }

    private func responderChanged(_ gained: Bool) {
        guard !inputInvalidated else { return }
        firstResponder = gained
        if let hostActive { updateFocus(hostActive) }
        else { forward { try pane.focus(gained) } }
    }

    public override func becomeFirstResponder() -> Bool {
        guard !inputInvalidated else { return false }
        responderChanged(true)
        return true
    }

    public override func resignFirstResponder() -> Bool {
        responderChanged(false)
        return true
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
            lastCursor = nil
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
        if projection?.grid != next.grid || projection?.layerFrame != next.layerFrame || projection?.scale != next.scale {
            lastCursor = nil
        }
        physical = face
        projection = next
    }

    func failed(_ error: Error) {
        if error is DrawFailure { healthy = false }
        onError?(error)
    }

    func completed(_ frame: FrameModel, projection drawn: PhysicalViewGeometry?, success: Bool) {
        if deferredScale != nil && !frame.held { reconcileSurface() }
        guard success else { return }
        healthy = true
        let geometry = projection?.grid ?? pane.geometry
        guard PaneSurface.accepts(frame, for: geometry), projection?.layerFrame == drawn?.layerFrame,
              projection?.scale == drawn?.scale else { return }
        lastCursor = frame.cursor.map { (x: $0.x, y: $0.y) }
        cursorGeometry = geometry
    }

    public override func viewWillMove(toWindow newWindow: NSWindow?) {
        if hostActive != nil, !inputInvalidated, newWindow == nil || window != nil {
            detachInput()
        }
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
        layer.contents = nil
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

// MARK: Input method (NSTextInputClient)

// AppKit's input context calls these while it composes text. Marked text
// stays in the view and is drawn at the cursor; only committed text reaches
// the pty, as the key event's text when it arrives inside keyDown, else as
// text on its own.
extension PaneView: @preconcurrency NSTextInputClient {
    public func insertText(_ string: Any, replacementRange: NSRange) {
        guard acceptsIME else { return }
        let text = plainText(string)
        clearMarkedText()
        guard !text.isEmpty else { return }
        if interpretation != nil {
            interpretation?.commits.append(text)
            return
        }
        forward { try pane.send(key: KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, text: text)) }
    }

    public func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        guard acceptsIME else { return }
        let text = plainText(string)
        markedText = text.isEmpty ? nil : text
        markedSelection = selectedRange
    }

    public func unmarkText() {
        guard acceptsIME else { return }
        clearMarkedText()
    }

    public func selectedRange() -> NSRange {
        markedText == nil ? NSRange(location: NSNotFound, length: 0) : markedSelection
    }

    public func markedRange() -> NSRange {
        guard let markedText else { return NSRange(location: NSNotFound, length: 0) }
        return NSRange(location: 0, length: (markedText as NSString).length)
    }

    public func hasMarkedText() -> Bool {
        markedText != nil
    }

    public func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?) -> NSAttributedString? {
        nil
    }

    public func validAttributesForMarkedText() -> [NSAttributedString.Key] {
        []
    }

    private func markedBounds(_ text: String, range: NSRange, columns: Int) -> (characters: NSRange, cells: Range<Int>) {
        let lower = max(0, range.location)
        let upper = lower + min(max(0, range.length), Int.max - lower)
        var start = 0, end = 0
        var left = 0, right = 0
        for character in text {
            if end >= upper || right >= columns { break }
            let next = end + character.utf16.count
            if lower == upper && next > lower { break }
            end = next
            right = min(columns, right + cellWidth(of: character))
            if end <= lower {
                start = end
                left = right
            }
        }
        return (NSRange(location: start, length: end - start), left..<right)
    }

    public func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
        actualRange?.pointee = NSRange(location: NSNotFound, length: 0)
        let g = pane.geometry
        if cursorGeometry != g { lastCursor = nil }
        let cursor = lastCursor ?? (x: 0, y: 0)
        let rect: NSRect
        if physical != nil {
            guard let projection = inputProjection, projection.grid == g,
                  let cell = projection.imeRect(column: cursor.x, row: cursor.y) else { return .zero }
            rect = cell
        } else {
            rect = NSRect(x: cursor.x * Int(g.cellWidth), y: cursor.y * Int(g.cellHeight),
                          width: Int(g.cellWidth), height: Int(g.cellHeight))
        }
        var target = rect
        if range.location == NSNotFound {
            target.size.width = 0
        } else if let markedText {
            let bounds = markedBounds(markedText, range: range, columns: Int(g.cols) - cursor.x)
            actualRange?.pointee = bounds.characters
            target.origin.x += CGFloat(bounds.cells.lowerBound) * rect.width
            target.size.width = CGFloat(bounds.cells.count) * rect.width
        } else {
            if range.length == 0 { target.size.width = 0 }
            actualRange?.pointee = NSRange(location: 0, length: range.length == 0 ? 0 : 1)
        }
        guard let window else { return target }
        return window.convertToScreen(convert(target, to: nil))
    }

    public func characterIndex(for point: NSPoint) -> Int {
        NSNotFound
    }

    /// Commands the input context sends (moveLeft:, insertNewline:) reach the
    /// program as key events from keyDown, so the view does nothing here.
    public override func doCommand(by selector: Selector) {}

    private func plainText(_ string: Any) -> String {
        (string as? NSAttributedString)?.string ?? (string as? String) ?? ""
    }

    private func clearMarkedText() {
        markedText = nil
        markedSelection = NSRange(location: NSNotFound, length: 0)
    }
}
