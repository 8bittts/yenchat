// The AppKit view that hosts a pane's surface and forwards events. It owns
// no terminal state: it maps AppKit events to the pane's input calls and
// shows the latest drawn frame as its layer's contents. Showing it needs a
// window, which this package's proof never opens (needs-window rows in
// rebuild/rows/vt-pane-wiring.jsonl).
import AppKit

@MainActor
public final class PaneView: NSView {
    public let pane: Pane
    /// Errors from forwarded events, for the host to surface.
    public var onError: ((Error) -> Void)?
    private var pressedButtons = 0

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
        let frame = try pane.capture()
        let bitmap = try pane.draw(frame, scale: scale)
        layer?.contentsScale = scale
        layer?.contents = bitmap.image()
        return frame
    }

    // MARK: Keys

    public override func keyDown(with event: NSEvent) { forward { try pane.send(key: KeyMap.input(event)) } }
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

extension PaneView: @preconcurrency NSTextInputClient {
    public func insertText(_ string: Any, replacementRange: NSRange) {}
    public func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {}
    public func unmarkText() {}
    public func selectedRange() -> NSRange { NSRange(location: NSNotFound, length: 0) }
    public func markedRange() -> NSRange { NSRange(location: NSNotFound, length: 0) }
    public func hasMarkedText() -> Bool { false }
    public func attributedSubstring(forProposedRange range: NSRange, actualRange: NSRangePointer?) -> NSAttributedString? { nil }
    public func validAttributesForMarkedText() -> [NSAttributedString.Key] { [] }
    public func firstRect(forCharacterRange range: NSRange, actualRange: NSRangePointer?) -> NSRect { .zero }
    public func characterIndex(for point: NSPoint) -> Int { NSNotFound }
}
