// One terminal pane: a child on a pty, a libghostty-vt terminal, effects, a
// render pipeline, input, and search. The public API follows the adapter
// operations product code calls (rebuild/rows/adapter-operations.jsonl);
// rebuild/vt-pane/adapter-coverage.json records which ones it provides.
//
// Data flow: the pty reader buffers at most one window of bytes
// for the terminal queue, the parser runs the effects inside
// ghostty_terminal_vt_write(), the write_pty effect queues replies on the pty
// writer, and capture() updates the render state and copies a frame out.
import CoreGraphics
import Dispatch
import Foundation
import GhosttyVt
import Synchronization

public struct PaneConfiguration: Sendable {
    public var launch: LaunchSpec
    public var cols: UInt16
    public var rows: UInt16
    public var font: FontSpec
    /// Physical cell size for the initial PTY and terminal. Nil uses the font's point metrics.
    public var initialCellPixels: (width: UInt32, height: UInt32)?
    public var scrollback: ScrollbackLimits
    public var identity: Identity
    public var optionAsAlt: OptionAsAlt
    public var colorScheme: ColorScheme
    /// The reference answers ENQ with its `enquiry-response`, empty by default.
    public var enquiryResponse: String
    /// How long a render hold may last before the pane ends it.
    public var renderHoldTimeout: TimeInterval
    /// The Kitty image mediums the reference enables, restricted to this
    /// temporary folder; nil turns the file mediums off.
    public var kittyTempDirectory: String?
    /// The theme's default colors and palette; nil keeps the library's.
    public var theme: PaneTheme?
    /// Mode 2027 from the start, as the reference's default
    /// `grapheme-width-method = unicode` sets it.
    public var graphemeClustering: Bool
    /// The reference's `cursor-style-blink`; nil is unset, which blinks.
    public var cursorBlink: Bool?
    public var label: String

    public init(launch: LaunchSpec, cols: UInt16 = 80, rows: UInt16 = 24, font: FontSpec = .systemMonospaced,
                scrollback: ScrollbackLimits = .reference, identity: Identity, optionAsAlt: OptionAsAlt = .none,
                colorScheme: ColorScheme = .dark, enquiryResponse: String = "", renderHoldTimeout: TimeInterval = 1,
                kittyTempDirectory: String? = nil, theme: PaneTheme? = nil, graphemeClustering: Bool = true,
                cursorBlink: Bool? = nil, label: String = "pane") {
        self.launch = launch
        self.cols = cols
        self.rows = rows
        self.font = font
        self.scrollback = scrollback
        self.identity = identity
        self.optionAsAlt = optionAsAlt
        self.colorScheme = colorScheme
        self.enquiryResponse = enquiryResponse
        self.renderHoldTimeout = renderHoldTimeout
        self.kittyTempDirectory = kittyTempDirectory
        self.theme = theme
        self.graphemeClustering = graphemeClustering
        self.cursorBlink = cursorBlink
        self.label = label
    }
}

/// Switches for the negative controls. They are internal, so only the
/// package's own tests can turn a rule off.
struct PaneTestSwitches: Sendable {
    var resizeTerminal: @Sendable (TerminalCore, Geometry) throws -> Void = { try $0.resize($1) }
    var resizeError: (@Sendable (Geometry) -> Int32?)?
    var liveCaptureError: (@Sendable () -> VTError?)?
    var registerRenderHold = true
    var reapplyOptionAsAlt = true
    /// Records where render-state and search calls run.
    var probe: ExecutorProbe?
    var endUpdateOnTerminalQueue = false
    var searchTickOnTerminalQueue = false
}

public final class Pane: @unchecked Sendable {
    public let configuration: PaneConfiguration
    private let customDrawer: FrameDrawing?
    private let fontDrawer: Mutex<CoreGraphicsDrawer>
    public var drawer: FrameDrawing { customDrawer ?? fontDrawer.withLock { $0 } }
    var currentFont: FontSpec { fontDrawer.withLock { $0.font } }

    /// Replace the complete feature list. An empty list restores the launch font.
    public func applyFontFeatures(_ setting: FontFeatureSetting) throws(FontFeatureError) {
        var next = configuration.font
        if let features = try PaneFontFeatures(setting) {
            guard customDrawer == nil else { throw .customDrawer }
            next.features = features
        }
        let changed = fontDrawer.withLock { current in
            guard current.font != next else { return false }
            current = CoreGraphicsDrawer(font: next)
            return true
        }
        if changed { display.request() }
    }

    let core: TerminalCore
    let effects: EffectContext
    let renderer: RenderPipeline
    let input: InputEncoder
    let switches: PaneTestSwitches
    private var process: PTYProcess!
    private let sink: EventSink
    private var imageCache: [UInt64: ImagePixels] = [:]
    /// Images whose pixels were copied out of the terminal; owned by imageLock.
    private(set) var imagePixelCopies = 0
    private let imageLock = NSLock()
    let display = PaneDisplay()
    private let finalScreen = Atomic<Bool>(false)
    private let ended = DispatchSemaphore(value: 0)
    private let exited = DispatchSemaphore(value: 0)

    /// surface.create: start the child and the terminal.
    public convenience init(configuration c: PaneConfiguration, clipboard: PaneClipboard = DenyingClipboard(),
                            sink: EventSink, drawer: FrameDrawing? = nil) throws {
        try self.init(configuration: c, clipboard: clipboard, sink: sink, drawer: drawer,
                      testSwitches: PaneTestSwitches())
    }

    init(configuration c: PaneConfiguration, clipboard: PaneClipboard = DenyingClipboard(), sink: EventSink,
         drawer: FrameDrawing? = nil, testSwitches: PaneTestSwitches) throws {
        guard !c.identity.terminfoName.isEmpty, !c.identity.terminfoName.utf8.contains(0) else {
            throw VTError.host("The terminal name cannot be empty or contain a null byte")
        }
        try VTLibrary.bootstrap()
        configuration = c
        switches = testSwitches
        self.sink = sink
        customDrawer = drawer
        fontDrawer = Mutex(CoreGraphicsDrawer(font: c.font))
        let geometry: Geometry
        if let cell = c.initialCellPixels {
            geometry = Geometry(cols: c.cols, rows: c.rows, cellWidth: cell.width, cellHeight: cell.height)
            try Self.validateWinsize(geometry)
        } else {
            let cell = c.font.cellSize()
            geometry = Geometry(cols: c.cols, rows: c.rows, cellWidth: UInt32(cell.width), cellHeight: UInt32(cell.height))
        }
        core = try TerminalCore(geometry: geometry, scrollback: c.scrollback, label: c.label)
        try core.applyStartModes(graphemeClustering: c.graphemeClustering, cursorBlink: c.cursorBlink)
        try core.applyTheme(c.theme)
        renderer = try RenderPipeline(core: core, holdTimeout: c.renderHoldTimeout, sink: sink, probe: testSwitches.probe,
                                      endUpdateOnTerminalQueue: testSwitches.endUpdateOnTerminalQueue)
        input = try InputEncoder(core: core, optionAsAlt: c.optionAsAlt)
        input.reapplyOptionAsAlt = testSwitches.reapplyOptionAsAlt
        // The pty does not exist yet, so the write callback reaches it through
        // a box filled in below, before the reader starts.
        let writer = PTYWriterBox()
        effects = EffectContext(sink: sink, writePTY: { writer.write($0) }, clipboard: clipboard, identity: c.identity,
                                colorScheme: c.colorScheme, geometry: geometry, enquiry: c.enquiryResponse)
        effects.renderer = renderer
        var effectSwitches = EffectSwitches()
        effectSwitches.renderHold = testSwitches.registerRenderHold
        try core.perform { t in
            try installEffects(t, context: effects, switches: effectSwitches)
            core.own(callbackContext: effects)
            try configureImages(t, tempDirectory: c.kittyTempDirectory)
        }
        let core = core
        let endedSignal = ended
        let exitedSignal = exited
        process = try PTYProcess(
            spec: c.launch, geometry: geometry, label: c.label, term: c.identity.terminfoName,
            onOutput: { [display] bytes in
                core.write(bytes)
                display.request()
            },
            onEnd: {
                sink.send(.outputEnded)
                endedSignal.signal()
            },
            onExit: { status in
                sink.send(.childExited(status))
                exitedSignal.signal()
            })
        writer.process = process
        process.startReading()
    }

    deinit {
        process?.terminate(grace: 0.5)
    }

    private func configureImages(_ t: GhosttyTerminal, tempDirectory: String?) throws {
        var on = tempDirectory != nil
        try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_FILE, &on),
               "terminal_set(KITTY_IMAGE_MEDIUM_FILE)")
        try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_SHARED_MEM, &on),
               "terminal_set(KITTY_IMAGE_MEDIUM_SHARED_MEM)")
        if let dir = tempDirectory {
            try Array(dir.utf8).withUnsafeBufferPointer { buf in
                var s = GhosttyString(ptr: buf.baseAddress, len: buf.count)
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_TEMP_FILE, &s),
                       "terminal_set(KITTY_IMAGE_MEDIUM_TEMP_FILE)")
            }
        } else {
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_TEMP_FILE, nil),
                   "terminal_set(KITTY_IMAGE_MEDIUM_TEMP_FILE)")
        }
    }

    // MARK: Process (events.process, process.query, surface.free)

    public var childPID: pid_t { process.pid }
    public var exitStatus: ProcessExit? { process.exit }
    public var bytesRead: Int { process.totalBytesRead }
    public var foregroundProcessGroup: pid_t { process.foregroundProcessGroup }

    /// Wait until the exit status is available and its event is queued. Output can still be in flight.
    public func waitForExit(timeout: TimeInterval) -> Bool {
        let ok = exited.wait(timeout: .now() + timeout) == .success
        if ok { exited.signal() }
        return ok
    }

    /// Wait until the reader has seen the end of the output; false on timeout.
    public func waitForOutputEnd(timeout: TimeInterval) -> Bool {
        let ok = ended.wait(timeout: .now() + timeout) == .success
        if ok { ended.signal() }
        return ok
    }

    public func signal(_ sig: Int32) throws {
        try process.signal(sig)
    }

    /// surface.free: hang up, then kill the recorded pid if it lingers.
    @discardableResult
    public func close(grace: TimeInterval = 2) -> ProcessExit? {
        process.terminate(grace: grace)
    }

    // MARK: Input (input.key, input.text, input.mouse, input.focus)

    /// Encode one key event with the terminal's current modes and send it.
    @discardableResult
    public func send(key: KeyInput) throws -> [UInt8] {
        let bytes = try input.encode(key)
        process.write(bytes)
        return bytes
    }

    /// Text that does not come from a key event goes through paste.
    public func paste(_ text: String, allowUnsafe: Bool = false) throws -> PasteOutcome {
        try input.paste(text, allowUnsafe: allowUnsafe)
    }

    @discardableResult
    public func send(mouse: MouseInput) throws -> [UInt8] {
        let bytes = try input.encode(mouse, geometry: core.perform { _ in core.geometry })
        process.write(bytes)
        return bytes
    }

    @discardableResult
    public func focus(_ gained: Bool) throws -> [UInt8] {
        core.perform { _ in _focused = gained }
        display.request()
        let bytes = try input.encodeFocus(gained)
        process.write(bytes)
        return bytes
    }

    /// The system double-click interval, which the view passes in.
    public var repeatClickInterval: TimeInterval {
        get { core.perform { _ in TimeInterval(input.repeatIntervalNs) / 1_000_000_000 } }
        set { core.perform { _ in input.repeatIntervalNs = UInt64(max(0, newValue) * 1_000_000_000) } }
    }

    public var optionAsAlt: OptionAsAlt {
        get { core.perform { _ in input.optionAsAlt } }
        set { core.perform { _ in input.optionAsAlt = newValue } }
    }

    /// Wait until every byte queued for the child has been written.
    public func flushInput() {
        process.drainWrites()
    }

    // MARK: Selection (input.selection-read)

    @discardableResult
    public func selectionGesture(_ kind: GestureKind, x: Double, y: Double, timeNs: UInt64) throws -> String? {
        let g = core.perform { _ in core.geometry }
        // NO_VALUE is not an error: a single press selects nothing yet, and a
        // release never produces a selection (guide-selection: Mouse
        // gestures). A press with no selection clears the old one.
        if let sel = try input.gesture(kind, x: x, y: y, timeNs: timeNs, geometry: g) {
            try core.setSelection(sel)
            display.request()
        } else if kind == .press {
            try core.setSelection(nil)
            display.request()
        }
        return try core.selectionText()
    }

    public func selectionText() throws -> String? {
        try core.selectionText()
    }

    public func gestureClickCount() throws -> Int {
        try input.gestureClickCount()
    }

    // MARK: Geometry (render.geometry)

    public var geometry: Geometry { core.perform { _ in core.geometry } }

    public func resize(cols: UInt16, rows: UInt16) throws {
        try updateGeometry {
            $0.cols = cols
            $0.rows = rows
        }
    }

    /// Physical pixels per cell. Omitted grid dimensions retain their values at commit time.
    public func resize(cols: UInt16? = nil, rows: UInt16? = nil, cellWidth: UInt32, cellHeight: UInt32) throws {
        try updateGeometry {
            if let cols { $0.cols = cols }
            if let rows { $0.rows = rows }
            $0.cellWidth = cellWidth
            $0.cellHeight = cellHeight
        }
    }

    private static func validateWinsize(_ g: Geometry) throws {
        // The PTY winsize must represent the same pixel totals as the terminal.
        guard g.cols > 0, g.rows > 0, g.cellWidth > 0, g.cellHeight > 0,
              g.cellWidth <= UInt32(UInt16.max / g.cols),
              g.cellHeight <= UInt32(UInt16.max / g.rows) else {
            throw VTError.result(call: "terminal_resize", code: GHOSTTY_INVALID_VALUE.rawValue)
        }
    }

    // Only a natural exit with drained output leaves a view to lay out after PTY teardown.
    func retainFinalScreen() {
        finalScreen.store(true, ordering: .releasing)
    }

    func fitDisplay(_ request: Geometry) throws {
        try updateGeometry(resizePTY: !finalScreen.load(ordering: .acquiring)) { $0 = request }
    }

    private func updateGeometry(resizePTY: Bool = true, _ change: (inout Geometry) -> Void) throws {
        try core.perform { _ in
            let previous = core.geometry
            var g = previous
            change(&g)
            try Self.validateWinsize(g)
            if g != previous { g.revision &+= 1 }
            // Reversing terminal reflow cannot restore lost cells or a render hold.
            if resizePTY { try process.resize(g, injectedError: switches.resizeError?(g)) }
            do {
                try switches.resizeTerminal(core, g)
            } catch {
                if resizePTY { try process.resize(previous) }
                throw error
            }
            effects.geometry = g
        }
        display.request()
    }

    // MARK: Terminal state (events.terminal)

    public func screenText() throws -> String {
        try core.text()
    }

    public var title: String { (try? core.string(GHOSTTY_TERMINAL_DATA_TITLE, "TITLE")) ?? "" }
    public var workingDirectory: String { (try? core.string(GHOSTTY_TERMINAL_DATA_PWD, "PWD")) ?? "" }

    public func mode(_ value: UInt16, ansi: Bool = false) throws -> Bool {
        try core.mode(ghostty_mode_new(value, ansi))
    }

    public var colorScheme: ColorScheme {
        get { core.perform { _ in effects.colorScheme } }
        set {
            core.perform { _ in effects.colorScheme = newValue }
            display.request()
        }
    }

    public func effectCounts() -> [String: Int] {
        core.perform { _ in effects.effectsSeen }
    }

    // MARK: Scrollback

    public func scrollbackMaxBytes() throws -> Int? { try core.scrollbackMaxBytes() }
    public func scrollbackRows() throws -> Int { try core.scrollbackRows() }
    public func memory() throws -> MemoryReport { try core.memory() }

    public func scrollToTop() throws {
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_TOP, value: .init()))
        display.request()
    }

    public func scrollToBottom() throws {
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM, value: .init()))
        display.request()
    }

    // MARK: Search (events.search)

    public func search(_ needle: String) throws -> SearchResult {
        defer { display.request() }
        return try PaneSearch(core: core, probe: switches.probe, tickOnTerminalQueue: switches.searchTickOnTerminalQueue)
            .find(needle)
    }

    // MARK: Rendering (events.render)

    /// Update the render state, copy the frame, and clean.
    public func capture() throws -> FrameModel {
        var frame = try renderer.capture()
        if !frame.held, let error = switches.liveCaptureError?() { throw error }
        core.perform { _ in
            frame.focused = _focused
            frame.cursorBlinkOn = _cursorBlinkOn
        }
        try copyImages(for: frame)
        return frame
    }

    // Owned by the terminal queue.
    private var _cursorBlinkOn = true
    private var _focused = true

    /// The host's cursor blink phase, flipped on its blink timer; a blinking
    /// cursor style is drawn only while it is on.
    public var cursorBlinkOn: Bool {
        get { core.perform { _ in _cursorBlinkOn } }
        set {
            core.perform { _ in _cursorBlinkOn = newValue }
            display.request()
        }
    }

    /// Whether the pane has focus, as the host last reported through focus(_:).
    public var isFocused: Bool { core.perform { _ in _focused } }

    public var renderHoldActive: Bool { renderer.isHeld }
    public var renderHoldTimeouts: Int { renderer.holdTimeouts }

    /// Draw a frame offscreen into a bitmap. No window is involved.
    public func draw(_ frame: FrameModel, scale: CGFloat = 1) throws -> Bitmap {
        imageLock.lock()
        let images = imageCache
        imageLock.unlock()
        return try render(frame, images: images, drawer: drawer, scale: scale)
    }

    /// Copy each placed image's pixels once per generation (guide-images:
    /// key the texture cache by generation). The pixels are borrowed from the
    /// terminal, so the copy runs on the terminal queue.
    private func copyImages(for frame: FrameModel) throws {
        imageLock.lock()
        let missing = frame.images.filter { imageCache[$0.generation] == nil }
        imageLock.unlock()
        guard !missing.isEmpty else { return }
        let copied: [(UInt64, ImagePixels)] = try core.perform { t in
            var graphics: GhosttyKittyGraphics?
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, &graphics),
                   "terminal_get(KITTY_GRAPHICS)")
            return try missing.compactMap { p in
                guard let image = ghostty_kitty_graphics_image(graphics, p.imageID) else { return nil }
                var generation: UInt64 = 0
                try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_GENERATION, &generation),
                       "kitty_graphics_image_get(GENERATION)")
                // A newer generation arrived after the capture; the next frame gets it.
                guard generation == p.generation else { return nil }
                var width: UInt32 = 0
                var height: UInt32 = 0
                var format = GHOSTTY_KITTY_IMAGE_FORMAT_RGBA
                var pixels = GhosttyString()
                try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_WIDTH, &width),
                       "kitty_graphics_image_get(WIDTH)")
                try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_HEIGHT, &height),
                       "kitty_graphics_image_get(HEIGHT)")
                try vt(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_FORMAT, &format),
                       "kitty_graphics_image_get(FORMAT)")
                guard try vtValue(ghostty_kitty_graphics_image_get(image, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_PIXELS, &pixels),
                                  "kitty_graphics_image_get(PIXELS)") else { return nil }
                guard let rgba = toRGBA(copyBytes(pixels), format: format, count: Int(width) * Int(height)) else {
                    return nil
                }
                return (p.generation, ImagePixels(width: Int(width), height: Int(height), rgba: rgba))
            }
        }
        imageLock.lock()
        imagePixelCopies += copied.count
        for (generation, px) in copied { imageCache[generation] = px }
        let live = Set(frame.images.map(\.generation))
        imageCache = imageCache.filter { live.contains($0.key) }
        imageLock.unlock()
    }
}

/// Widen the library's decoded formats to RGBA for drawing.
private func toRGBA(_ bytes: [UInt8], format: GhosttyKittyImageFormat, count: Int) -> [UInt8]? {
    switch format {
    case GHOSTTY_KITTY_IMAGE_FORMAT_RGBA:
        return bytes.count == count * 4 ? bytes : nil
    case GHOSTTY_KITTY_IMAGE_FORMAT_RGB:
        guard bytes.count == count * 3 else { return nil }
        var out = [UInt8](repeating: 255, count: count * 4)
        for i in 0..<count { out[i * 4] = bytes[i * 3]; out[i * 4 + 1] = bytes[i * 3 + 1]; out[i * 4 + 2] = bytes[i * 3 + 2] }
        return out
    case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY_ALPHA:
        guard bytes.count == count * 2 else { return nil }
        var out = [UInt8](repeating: 0, count: count * 4)
        for i in 0..<count { let v = bytes[i * 2]; out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; out[i * 4 + 3] = bytes[i * 2 + 1] }
        return out
    case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY:
        guard bytes.count == count else { return nil }
        var out = [UInt8](repeating: 255, count: count * 4)
        for i in 0..<count { out[i * 4] = bytes[i]; out[i * 4 + 1] = bytes[i]; out[i * 4 + 2] = bytes[i] }
        return out
    default:
        return nil
    }
}

/// Lets the write_pty callback reach a pty created after the callbacks.
private final class PTYWriterBox: @unchecked Sendable {
    private let lock = NSLock()
    private weak var _process: PTYProcess?
    var process: PTYProcess? {
        get { lock.lock(); defer { lock.unlock() }; return _process }
        set { lock.lock(); _process = newValue; lock.unlock() }
    }

    func write(_ bytes: [UInt8]) {
        process?.write(bytes)
    }
}
