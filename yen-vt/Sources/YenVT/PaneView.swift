// The AppKit view that hosts a pane's surface and forwards events. It owns
// no terminal state: it maps AppKit events to the pane's input calls and
// shows the latest drawn frame as its layer's contents. Showing it needs a
// window, which this package's proof never opens (needs-window rows in
// rebuild/rows/vt-pane-wiring.jsonl).
import AppKit
import GhosttyVt

@MainActor
public final class PaneView: NSView {
    public let pane: Pane
    /// Errors from forwarded events, for the host to surface.
    public var onError: ((Error) -> Void)?
    private var pressedButtons = 0
    /// Input-method state: the marked text and its selection.
    var markedText: String?
    var markedSelection = NSRange(location: NSNotFound, length: 0)
    /// Text the input context committed during the current keyDown.
    var keyTextAccumulator: [String]?
    /// The cursor cell of the last refresh, for the candidate window.
    var lastCursor: (x: Int, y: Int)?

    public init(pane: Pane) {
        self.pane = pane
        let g = pane.geometry
        super.init(frame: NSRect(x: 0, y: 0, width: Int(g.widthPixels), height: Int(g.heightPixels)))
        wantsLayer = true
        pane.repeatClickInterval = NSEvent.doubleClickInterval
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) { nil }

    public override var acceptsFirstResponder: Bool { true }
    public override var isFlipped: Bool { true }

    /// Capture, draw offscreen and show the frame. The app calls this when an
    /// `events.render` tick arrives.
    @discardableResult
    public func refresh() throws -> FrameModel {
        let scale = window?.backingScaleFactor ?? 1
        var frame = try pane.capture()
        frame.preedit = markedText
        lastCursor = frame.cursor.map { (x: $0.x, y: $0.y) }
        let bitmap = try pane.draw(frame, scale: scale)
        layer?.contentsScale = scale
        layer?.contents = bitmap.image()
        return frame
    }

    // MARK: Keys

    /// The input context sees the key first; text it commits becomes the
    /// key's text, and a key it takes into marked text is sent as composing,
    /// which the encoder turns into no bytes. With no input context (no
    /// window) the key goes straight to the encoder.
    public override func keyDown(with event: NSEvent) {
        let wasComposing = hasMarkedText()
        keyTextAccumulator = []
        defer { keyTextAccumulator = nil }
        _ = inputContext?.handleEvent(event)
        let committed = keyTextAccumulator ?? []
        var key = KeyMap.input(event)
        if !committed.isEmpty {
            for text in committed {
                key.text = text
                forward { try pane.send(key: key) }
            }
            return
        }
        key.composing = wasComposing || hasMarkedText()
        forward { try pane.send(key: key) }
    }

    public override func keyUp(with event: NSEvent) { forward { try pane.send(key: KeyMap.input(event)) } }

    // MARK: Mouse: reported to the program when it asked, else a selection

    public override func mouseDown(with event: NSEvent) { pointer(event, .press, button: 1) }
    public override func mouseUp(with event: NSEvent) { pointer(event, .release, button: 1) }
    public override func mouseDragged(with event: NSEvent) { pointer(event, .motion, button: 1) }
    public override func rightMouseDown(with event: NSEvent) { pointer(event, .press, button: 2) }
    public override func rightMouseUp(with event: NSEvent) { pointer(event, .release, button: 2) }

    private func pointer(_ event: NSEvent, _ action: MouseInput.Action, button: UInt32) {
        let p = convert(event.locationInWindow, from: nil)
        if action == .press { pressedButtons += 1 }
        if action == .release { pressedButtons = max(0, pressedButtons - 1) }
        forward {
            let tracking = try pane.mode(1000) || pane.mode(1002) || pane.mode(1003)
            if tracking && !event.modifierFlags.contains(.shift) {
                try pane.send(mouse: MouseInput(action: action, button: button, mods: KeyMap.mods(event.modifierFlags),
                                                x: Float(p.x), y: Float(p.y), anyButtonPressed: pressedButtons > 0))
                return
            }
            guard button == 1 else { return }
            let kind: GestureKind = action == .press ? .press : action == .release ? .release : .drag
            let ns = UInt64(event.timestamp * 1_000_000_000)
            try pane.selectionGesture(kind, x: Double(p.x), y: Double(p.y), timeNs: ns)
        }
    }

    // MARK: Focus

    public override func becomeFirstResponder() -> Bool {
        forward { try pane.focus(true) }
        return true
    }

    public override func resignFirstResponder() -> Bool {
        forward { try pane.focus(false) }
        return true
    }

    // MARK: Size

    public override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        let g = pane.geometry
        let cols = UInt16(clamping: max(1, Int(newSize.width) / Int(max(g.cellWidth, 1))))
        let rows = UInt16(clamping: max(1, Int(newSize.height) / Int(max(g.cellHeight, 1))))
        guard cols != g.cols || rows != g.rows else { return }
        forward { try pane.resize(cols: cols, rows: rows) }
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
        let text = plainText(string)
        clearMarkedText()
        guard !text.isEmpty else { return }
        if keyTextAccumulator != nil {
            keyTextAccumulator?.append(text)
            return
        }
        forward { try pane.send(key: KeyInput(key: GHOSTTY_KEY_UNIDENTIFIED, text: text)) }
    }

    public func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        let text = plainText(string)
        markedText = text.isEmpty ? nil : text
        markedSelection = selectedRange
    }

    public func unmarkText() {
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

    /// The cursor cell of the last drawn frame, where the candidate window goes.
    public func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect {
        let g = pane.geometry
        let cursor = lastCursor ?? (x: 0, y: 0)
        let rect = NSRect(x: cursor.x * Int(g.cellWidth), y: cursor.y * Int(g.cellHeight),
                          width: Int(g.cellWidth), height: Int(g.cellHeight))
        guard let window else { return rect }
        return window.convertToScreen(convert(rect, to: nil))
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
