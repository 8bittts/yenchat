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
    /// The file that names the terminal of a pane's session; nil without a session.
    var sessionRecord: String?
    var cursorStyle = ConfigurationValues.CursorStyle.block
    /// Bytes of Kitty images; nil keeps the library's limit.
    var imageStorageLimit: UInt64?
    public var label: String
    var program = ProgramSettings()
    /// Draw at the refreshes of the display. Without it a frame follows each change at once and can tear.
    var vsync = true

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
    /// Records where rendering, image and search operations run.
    var probe: ExecutorProbe?
    var endUpdateOnTerminalQueue = false
    var searchTickOnTerminalQueue = false
    /// Run on the start queue: before the start reads anything, and just before it opens the terminal.
    var beforeStart, beforeSpawn: (@Sendable () throws -> Void)?
}

public final class Pane: @unchecked Sendable {
    public let configuration: PaneConfiguration
    private let font: Mutex<FontSpec>
    var currentFont: FontSpec { font.withLock { $0 } }

    /// Replace the complete feature list. An empty list restores the launch font.
    public func applyFontFeatures(_ setting: FontFeatureSetting) throws(FontFeatureError) {
        var next = configuration.font
        if let features = try PaneFontFeatures(setting) {
            next.features = features
        }
        let changed = font.withLock { current in
            guard current != next else { return false }
            current = next
            return true
        }
        if changed { display.request() }
    }

    let core: TerminalCore
    let effects: EffectContext
    let renderer: RenderPipeline
    let input: InputEncoder
    let switches: PaneTestSwitches
    private let child = PaneChild()
    private let sink: EventSink
    var imagePixelCopies: Int { renderer.imagePixelCopies }
    let display = PaneDisplay()
    let vsync: Bool
    let blink = CursorBlink()
    let output = InspectorOutputLog()
    let find: LiveSearch
    private let finalScreen = Atomic<Bool>(false)
    private let ended = DispatchSemaphore(value: 0)
    private let exited = DispatchSemaphore(value: 0)

    /// surface.create: start the child and the terminal.
    public convenience init(configuration c: PaneConfiguration, clipboard: PaneClipboard = DenyingClipboard(),
                            sink: EventSink) throws {
        try self.init(configuration: c, clipboard: clipboard, sink: sink,
                      testSwitches: PaneTestSwitches())
    }

    /// With `started` the child starts on a queue of its own, which then calls `started` with the error, if any.
    /// `prepare` runs there too, and the child reads its input before anything the person types.
    init(configuration c: PaneConfiguration, clipboard: PaneClipboard? = DenyingClipboard(), sink: EventSink,
         prepare: PaneStart.Prepare? = nil, testSwitches: PaneTestSwitches,
         started: (@Sendable ((any Error)?) -> Void)? = nil) throws {
        guard !c.identity.terminfoName.isEmpty, !c.identity.terminfoName.utf8.contains(0) else {
            throw VTError.host("The terminal name cannot be empty or contain a null byte")
        }
        try VTLibrary.bootstrap()
        configuration = c
        switches = testSwitches
        self.sink = sink
        font = Mutex(c.font)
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
        try core.applyCursorStyle(c.cursorStyle)
        vsync = c.vsync
        renderer = try RenderPipeline(core: core, holdTimeout: c.renderHoldTimeout, sink: sink, probe: testSwitches.probe,
                                      endUpdateOnTerminalQueue: testSwitches.endUpdateOnTerminalQueue)
        find = LiveSearch(core: core, redraw: display.request)
        renderer.search = find
        input = try InputEncoder(core: core, optionAsAlt: c.optionAsAlt)
        input.reapplyOptionAsAlt = testSwitches.reapplyOptionAsAlt
        // Weak, because the child's callbacks keep the terminal, which keeps the effects.
        effects = EffectContext(sink: sink, writePTY: { [weak child] in child?.write($0) }, clipboard: clipboard, identity: c.identity,
                                colorScheme: c.colorScheme, geometry: geometry, enquiry: c.enquiryResponse)
        try effects.apply(c.program, to: core)
        effects.renderer = renderer
        effects.prompts = core.prompts
        effects.passwords = core.passwords
        core.selectionChanged = { sink.send(.selectionChanged) }
        core.written = { [effects, weak find] in
            effects.settle()
            find?.changed()
        }
        var effectSwitches = EffectSwitches()
        effectSwitches.renderHold = testSwitches.registerRenderHold
        try core.perform { t in
            try installEffects(t, context: effects, switches: effectSwitches)
            core.own(callbackContext: effects)
            try configureImages(t, storageLimit: c.imageStorageLimit, tempDirectory: c.kittyTempDirectory)
        }
        renderer.newRows = { [weak self] in try self?.followNewRows() }
        renderer.linkColumns = { [weak self] in try self?.linkColumns() ?? [:] }
        try c.launch.validate(term: c.identity.terminfoName)
        let start = childStart(prepare ?? { [launch = c.launch] _ in PaneStart(launch: launch) })
        guard let started else {
            try start()
            return
        }
        DispatchQueue(label: "yen-vt.pty.start.\(c.label)", qos: .userInitiated).async {
            do {
                try start()
                started(nil)
            } catch { started(error) }
        }
    }

    /// Holds no pane, so a pane can go while its child starts.
    private func childStart(_ prepare: @escaping PaneStart.Prepare) -> @Sendable () throws -> Void {
        let label = configuration.label, term = configuration.identity.terminfoName, record = configuration.sessionRecord
        return { [core, sink, child, display, blink, output, ended, exited, switches] in
            do {
                try switches.beforeStart?()
                let start = try prepare { child.isCancelled }
                let session = record.flatMap { start.input.isEmpty ? nil : SessionInput(record: $0, bytes: start.input) }
                if let folder = start.launch.workingDirectory {
                    try core.setWorkingDirectory(folder)
                    sink.send(.startFolder(folder))
                }
                try child.beginSpawn()
                try switches.beforeSpawn?()
                let geometry = core.perform { _ in core.geometry }
                let process = try PTYProcess(
                    spec: start.launch, geometry: geometry, label: label, term: term, sessionInput: session,
                    mayLaunch: { child.mayLaunch() }, onFailure: { sink.send(.failed($0)) },
                    onOutput: { bytes in
                        do {
                            try output.feed(bytes) { (try? core.flag(GHOSTTY_TERMINAL_DATA_VT_GROUND)) == true }
                        } catch { sink.send(.failed(String(describing: error))) }
                        core.write(bytes)
                        blink.restart()
                        display.request()
                    },
                    onEnd: {
                        sink.send(.outputEnded)
                        ended.signal()
                    },
                    onExit: { [weak child] status in
                        // Whoever hears of the exit can ask the pane for its status.
                        _ = child?.settled()
                        sink.send(.childExited(status))
                        exited.signal()
                    })
                core.perform { _ in
                    if core.geometry != geometry {
                        do { try process.resize(core.geometry) } catch { sink.send(.failed(String(describing: error))) }
                    }
                    child.arrive(process, input: session == nil ? start.input : [])
                }
                process.startReading()
                if child.isCancelled { process.terminate(grace: 0.5) }
            } catch {
                child.fail()
                throw error
            }
        }
    }

    deinit {
        pointer.autoscroll?.cancel()
        child.cancel()
        child.process?.terminate(grace: 0.5)
    }

    private func configureImages(_ t: GhosttyTerminal, storageLimit: UInt64?, tempDirectory: String?) throws {
        // The reference's image-storage-limit; the library alone keeps 10 MB.
        var limit = storageLimit ?? 320_000_000
        try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &limit),
               "terminal_set(KITTY_IMAGE_STORAGE_LIMIT)")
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

    /// 0 before the child exists.
    public var childPID: pid_t { child.process?.pid ?? 0 }
    /// Whether the program runs or ran. Until then a close cancels it.
    var hasLaunched: Bool { child.hasLaunched }
    var endedWithoutChild: Bool { child.isOver }
    var childStarted: ContinuousClock.Instant? { child.process?.started }
    public var exitStatus: ProcessExit? { child.process?.exit }
    public var bytesRead: Int { child.process?.totalBytesRead ?? 0 }
    public var foregroundProcessGroup: pid_t { child.process?.foregroundProcessGroup ?? -1 }
    /// Nil also without a child.
    var readsPassword: Bool? { child.process?.readsPassword }

    /// The queue that parses the output asks for a password prompt, so it gets its own terminal of the session.
    func recordOutput(text: Bool, isSecure: @escaping @MainActor () -> Bool) {
        nonisolated(unsafe) let session = configuration.sessionRecord.map(SessionTerminal.init(record:))
        output.turnOn(text: text, readsPassword: { [weak child] in
            session.map { $0.readsPassword() } ?? child?.process?.readsPassword
        }, isSecure: isSecure)
    }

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
        try child.process?.signal(sig)
    }

    /// Keep a program that does not run yet from running. This never waits.
    func cancelStart() { child.cancel() }

    /// surface.free: hang up, then kill the recorded pid if it lingers. A start that has no child yet is cancelled.
    /// A start that hangs in the kernel holds this for at most `grace`, and its child ends when it arrives.
    @discardableResult
    public func close(grace: TimeInterval = 2) -> ProcessExit? {
        child.cancel()
        return child.settled(within: grace)?.terminate(grace: grace)
    }

    // MARK: Input (input.key, input.text, input.mouse, input.focus)

    /// Encode one key event with the terminal's current modes and send it.
    @discardableResult
    public func send(key: KeyInput) throws -> [UInt8] {
        try core.perform { _ in
            heldKey.track(key)
            let bytes = try input.encode(key)
            guard !bytes.isEmpty else { return bytes }
            write(bytes)
            guard !KeyMap.isModifier(key.key) else { return bytes }
            if input.settings.clearsSelectionOnTyping || key.key == GHOSTTY_KEY_ESCAPE { try clearSelection() }
            if input.settings.scrollsToBottomOnKeystroke { try followOutput() }
            return bytes
        }
    }

    /// The bytes of a key that waits for the rest of its sequence.
    func encode(key: KeyInput) throws -> [UInt8] {
        try core.perform { _ in try input.encode(key) }
    }

    /// Bytes from the person, which a read-only pane drops (Surface.zig queueIo).
    func write(_ bytes: [UInt8], holding keys: [KeyInput] = []) {
        core.perform { _ in
            guard !readOnly else { return }
            for key in keys { heldKey.track(key) }
            child.write(bytes)
        }
    }

    /// Bytes from the terminal itself.
    func reply(_ bytes: [UInt8]) {
        child.write(bytes)
    }

    /// Text that does not come from a key event goes through paste.
    public func paste(_ text: String, allowUnsafe: Bool = false, trustsBrackets: Bool = true) throws -> PasteOutcome {
        guard !text.isEmpty else { return .pasted }
        return try core.perform { _ in
            // The library trusts a bracketed paste, so the stricter rule comes first.
            if !readOnly, !allowUnsafe, !trustsBrackets, !ghostty_paste_is_safe(text, text.utf8.count) {
                return .needsConfirmation
            }
            // The library writes a paste itself, past `write`.
            let trusted = allowUnsafe || !input.settings.protectsPaste
            if !trusted, !input.settings.trustsBracketedPaste, try mode(2004), !Self.isSafe(text) { return .needsConfirmation }
            let outcome = readOnly ? .pasted : try input.paste(text, allowUnsafe: trusted)
            if outcome == .pasted { try followOutput() }
            return outcome
        }
    }

    private static func isSafe(_ text: String) -> Bool {
        Array(text.utf8).withUnsafeBytes { ghostty_paste_is_safe($0.bindMemory(to: CChar.self).baseAddress, $0.count) }
    }

    /// Whether the program wants the types of a clipboard instead of its text (mode 5522).
    func takesPasteEvents() throws -> Bool { try mode(5522) }

    func pasteEvent(_ types: [String], from location: GhosttyClipboardLocation) throws {
        try core.perform { _ in
            if !readOnly { try input.pasteEvent(types, from: location) }
        }
    }

    /// The text an input method is composing, or nil.
    func setMarkedText(_ text: String?) throws {
        try core.perform { _ in
            if input.settings.clearsSelectionOnTyping, markedText != nil || text != nil { try clearSelection() }
            markedText = text
        }
        display.request()
    }

    func clearSelection() throws {
        guard try core.selection() != nil else { return }
        try core.setSelection(nil)
        display.request()
    }

    /// Whether the program turned the keyboard off (KAM) and may.
    func keyboardLocked() throws -> Bool {
        try core.perform { _ in try input.settings.allowsKeyboardLock && mode(2, ansi: true) }
    }

    /// Show the last row when it is not the one of the last frame (renderer/generic.zig updateFrame).
    private func followNewRows() throws {
        guard input.settings.scrollsToBottomOnOutput else { return }
        let last = try core.gridRef(x: 0, y: UInt32(core.geometry.rows) - 1, tag: GHOSTTY_POINT_TAG_ACTIVE)
        guard last.node != lastRow?.node || last.y != lastRow?.y else { return }
        lastRow = last
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM, value: .init()))
    }

    /// Show the newest rows again after input.
    func followOutput() throws {
        guard try core.flag(GHOSTTY_TERMINAL_DATA_VIEWPORT_ACTIVE) != true else { return }
        try scrollToBottom()
    }

    var inputSettings: InputSettings {
        get { core.perform { _ in input.settings } }
        set { core.perform { _ in input.settings = newValue } }
    }

    @discardableResult
    public func send(mouse: MouseInput) throws -> [UInt8] {
        let bytes = try input.encode(mouse, geometry: core.perform { _ in core.geometry })
        write(bytes)
        return bytes
    }

    @discardableResult
    public func focus(_ gained: Bool) throws -> [UInt8] {
        try core.perform { _ in
            _focused = gained
            if !gained { for release in heldKey.releases() { try send(key: release) } }
        }
        if gained { blink.restart() }
        display.request()
        let bytes = try input.encodeFocus(gained)
        child.write(bytes)
        return bytes
    }

    /// The system double-click interval, which the view passes in.
    public var repeatClickInterval: TimeInterval {
        get { core.perform { _ in TimeInterval(input.settings.clickIntervalNs) / 1_000_000_000 } }
        set { core.perform { _ in input.settings.clickIntervalNs = UInt64(saturating: newValue * 1_000_000_000) } }
    }

    public var optionAsAlt: OptionAsAlt {
        get { core.perform { _ in input.optionAsAlt } }
        set { core.perform { _ in input.optionAsAlt = newValue } }
    }

    // MARK: Selection (input.selection-read)

    public func selectionText() throws -> String? {
        try core.selectionText()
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
            if resizePTY { try child.process?.resize(g, injectedError: switches.resizeError?(g)) }
            do {
                try switches.resizeTerminal(core, g)
            } catch {
                if resizePTY { try child.process?.resize(previous) }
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

    /// A long scrollback takes many steps, so the search leaves the caller's actor and stops when its task is cancelled.
    @concurrent
    public func search(_ needle: String) async throws -> SearchResult {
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
            frame.preedit = markedText
        }
        let phase = blink.phase()
        frame.cursorBlinkOn = phase.on
        if frame.cursorBlinks { frame.changes = min(phase.until, frame.changes ?? .distantFuture) }
        return frame
    }

    // Owned by the terminal queue.
    private var _focused = true
    private(set) var markedText: String?
    private var heldKey = HeldKey()
    var pointer = PanePointer()
    private var lastRow: GhosttyGridRef?
    private var _readOnly = false

    var readOnly: Bool {
        get { core.perform { _ in _readOnly } }
        set { core.perform { _ in _readOnly = newValue } }
    }

    /// Whether the pane has focus, as the host last reported through focus(_:).
    public var isFocused: Bool { core.perform { _ in _focused } }

    public var renderHoldActive: Bool { renderer.isHeld }
    public var renderHoldTimeouts: Int { renderer.holdTimeouts }
}
