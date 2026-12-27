// Keys, mouse, focus, paste and the selection gesture (guide-input,
// guide-selection). The encoders and the gesture belong to the terminal queue
// like the terminal itself. Each encoder is synced from the terminal right
// before each encode, and option-as-alt is set again after every sync,
// because the sync resets it.
import Foundation
import GhosttyVt

/// The macOS option-as-alt setting, as the reference config names it.
public enum OptionAsAlt: Sendable, Equatable {
    case none, both, left, right

    var value: GhosttyOptionAsAlt {
        switch self {
        case .none: return GHOSTTY_OPTION_AS_ALT_FALSE
        case .both: return GHOSTTY_OPTION_AS_ALT_TRUE
        case .left: return GHOSTTY_OPTION_AS_ALT_LEFT
        case .right: return GHOSTTY_OPTION_AS_ALT_RIGHT
        }
    }
}

/// One key event from the host, already mapped from AppKit (see KeyMap).
public struct KeyInput: Sendable, Equatable {
    public enum Action: Sendable { case press, release, repeatPress }
    public var key: GhosttyKey
    public var action: Action
    /// GHOSTTY_MODS_* bits.
    public var mods: UInt16
    public var consumedMods: UInt16
    /// The text the key produced with the current layout and modifiers.
    public var text: String
    /// The key's codepoint with no modifiers on the US layout, or 0.
    public var unshifted: UInt32
    public var composing: Bool

    public init(key: GhosttyKey, action: Action = .press, mods: UInt16 = 0, consumedMods: UInt16 = 0,
                text: String = "", unshifted: UInt32 = 0, composing: Bool = false) {
        self.key = key
        self.action = action
        self.mods = mods
        self.consumedMods = consumedMods
        self.text = text
        self.unshifted = unshifted
        self.composing = composing
    }
}

public struct MouseInput: Sendable, Equatable {
    public enum Action: Sendable { case press, release, motion }
    public var action: Action
    /// GhosttyMouseButton raw value, or nil for motion with no button.
    public var button: UInt32?
    public var mods: UInt16
    /// Surface pixels from the top-left.
    public var x: Float
    public var y: Float
    public var anyButtonPressed: Bool

    public init(action: Action, button: UInt32?, mods: UInt16 = 0, x: Float, y: Float, anyButtonPressed: Bool) {
        self.action = action
        self.button = button
        self.mods = mods
        self.x = x
        self.y = y
        self.anyButtonPressed = anyButtonPressed
    }
}

/// Settings of keys and the pointer, with the reference's defaults (Config.zig).
struct InputSettings: Sendable, Equatable {
    /// `selection-clear-on-typing`
    var clearsSelectionOnTyping = true
    /// `scroll-to-bottom = keystroke`
    var scrollsToBottomOnKeystroke = true
    /// `clipboard-paste-protection`: unsafe text asks first.
    var protectsPaste = true
    /// `clipboard-paste-bracketed-safe`: text in a bracketed paste is safe.
    var trustsBracketedPaste = true
    /// `scroll-to-bottom = output`
    var scrollsToBottomOnOutput = false
    /// `vt-kam-allowed`
    var allowsKeyboardLock = false
    /// `clipboard-codepoint-map`; the last entry that holds a codepoint counts.
    var copiedCodepoints: [CopiedCodepoints] = []
    /// `click-repeat-interval`: the longest gap between presses that counts as a repeat click.
    /// The host passes the system double-click interval.
    var clickIntervalNs: UInt64 = 500_000_000
    /// `selection-word-chars`; nil keeps the library's list, which is the reference's default.
    var wordBoundaries: [UInt32]?
    /// `mouse-reporting`
    var reportsMouse = true
    /// `mouse-shift-capture`
    var shiftCapture = ShiftCapture.whenRequested
    /// `clipboard-trim-trailing-spaces`
    var trimsCopiedSpaces = true
    /// `selection-clear-on-copy`
    var clearsSelectionOnCopy = false
    /// `copy-on-select`
    var copyOnSelect = CopyOnSelect.both
    /// `right-click-action`
    var rightClick = RightClick.menu
    /// `middle-click-action`
    var middleClick = MiddleClick.selection
    /// `mouse-scroll-multiplier`
    var scrollMultiplier = ScrollMultiplier()
    /// `mouse-hide-while-typing`
    var hidesPointerWhileTyping = false
    /// `cursor-click-to-move`
    var movesCursorOnClick = true
    /// `link-url`
    var matchesURLs = true
    /// `link-osc8`
    var followsHyperlinks = true
    /// `link-previews`
    var linkPreviews = LinkPreviews.all

    /// Whether a program that tracks the mouse also gets clicks made with Shift.
    enum ShiftCapture: Sendable, Equatable {
        case never, whenRequested, unlessRefused, always
    }

    enum CopyOnSelect: Sendable, Equatable {
        case none, primary, clipboard, both
    }

    enum RightClick: Sendable, Equatable {
        case ignore, paste, copy, copyOrPaste, menu
    }

    /// The clipboard a middle click pastes.
    enum MiddleClick: Sendable, Equatable {
        case selection, clipboard, ignore
    }

    enum LinkPreviews: Sendable, Equatable {
        case none, hyperlinks, all
    }

    /// Text that takes the place of some codepoints in a copy.
    struct CopiedCodepoints: Sendable, Equatable {
        let range: ClosedRange<UInt32>
        let text: String
    }

    struct ScrollMultiplier: Sendable, Equatable {
        var precise = 1.0, discrete = 3.0
    }
}

/// Physical pixels of the area the host gives the pane, and the first cell's offset in it.
struct PaneArea: Sendable, Equatable {
    var width, height, left, top: UInt32
}

public enum GestureKind: Sendable {
    case press, drag, release, autoscrollTick, deepPress
}

public enum PasteOutcome: Sendable, Equatable {
    case pasted
    /// The text is unsafe for the current modes; the host must confirm and
    /// call again with `allowUnsafe` (guide-input: Paste).
    case needsConfirmation
}

final class InputEncoder: @unchecked Sendable {
    private let core: TerminalCore
    // Owned by the terminal queue.
    private let keyEncoder: GhosttyKeyEncoder
    private let keyEvent: GhosttyKeyEvent
    private let mouseEncoder: GhosttyMouseEncoder
    private let mouseEvent: GhosttyMouseEvent
    /// Asks what a press would report without touching the last cell of `mouseEncoder`.
    private let trackingEncoder: GhosttyMouseEncoder
    private let trackingPress: GhosttyMouseEvent
    private let gesture: GhosttySelectionGesture
    var optionAsAlt: OptionAsAlt
    var settings = InputSettings()
    /// Nil is the cell grid alone.
    var area: PaneArea?
    /// False only in the negative control that skips the reapply after sync.
    var reapplyOptionAsAlt = true

    init(core: TerminalCore, optionAsAlt: OptionAsAlt) throws {
        self.core = core
        self.optionAsAlt = optionAsAlt
        var ke: GhosttyKeyEncoder?
        var kv: GhosttyKeyEvent?
        var me: GhosttyMouseEncoder?
        var mv: GhosttyMouseEvent?
        var te: GhosttyMouseEncoder?
        var tp: GhosttyMouseEvent?
        var g: GhosttySelectionGesture?
        try vt(ghostty_key_encoder_new(nil, &ke), "key_encoder_new")
        try vt(ghostty_key_event_new(nil, &kv), "key_event_new")
        try vt(ghostty_mouse_encoder_new(nil, &me), "mouse_encoder_new")
        try vt(ghostty_mouse_event_new(nil, &mv), "mouse_event_new")
        try vt(ghostty_mouse_encoder_new(nil, &te), "mouse_encoder_new")
        try vt(ghostty_mouse_event_new(nil, &tp), "mouse_event_new")
        try vt(ghostty_selection_gesture_new(nil, &g), "selection_gesture_new")
        guard let ke, let kv, let me, let mv, let te, let tp, let g else { throw VTError.host("encoder handles missing") }
        keyEncoder = ke
        keyEvent = kv
        mouseEncoder = me
        mouseEvent = mv
        trackingEncoder = te
        trackingPress = tp
        gesture = g
        var track = true
        try vt(ghostty_mouse_encoder_set(me, GHOSTTY_MOUSE_ENCODER_OPT_TRACK_LAST_CELL, &track),
               "mouse_encoder_set(TRACK_LAST_CELL)")
        var size = GhosttyMouseEncoderSize()
        size.size = MemoryLayout<GhosttyMouseEncoderSize>.size
        (size.screen_width, size.screen_height, size.cell_width, size.cell_height) = (1, 1, 1, 1)
        try vt(ghostty_mouse_encoder_set(te, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size), "mouse_encoder_set(SIZE)")
        try vt(ghostty_mouse_event_set_action(tp, GHOSTTY_MOUSE_ACTION_PRESS), "mouse_event_set_action")
        try vt(ghostty_mouse_event_set_button(tp, GHOSTTY_MOUSE_BUTTON_LEFT), "mouse_event_set_button")
    }

    deinit {
        let (ke, kv, me, mv, g) = (keyEncoder, keyEvent, mouseEncoder, mouseEvent, gesture)
        let (te, tp) = (trackingEncoder, trackingPress)
        core.perform { t in
            ghostty_selection_gesture_free(g, t)
            ghostty_mouse_event_free(tp)
            ghostty_mouse_encoder_free(te)
            ghostty_mouse_event_free(mv)
            ghostty_mouse_encoder_free(me)
            ghostty_key_event_free(kv)
            ghostty_key_encoder_free(ke)
        }
    }

    // MARK: Keys

    func encode(_ input: KeyInput) throws -> [UInt8] {
        try core.perform { t in
            try vt(ghostty_key_encoder_set_from_terminal(keyEncoder, t), "key_encoder_set_from_terminal")
            if reapplyOptionAsAlt {
                var value = optionAsAlt.value
                try vt(ghostty_key_encoder_set(keyEncoder, GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT, &value),
                       "key_encoder_set(MACOS_OPTION_AS_ALT)")
            }
            let action: GhosttyKeyAction = switch input.action {
            case .press: GHOSTTY_KEY_ACTION_PRESS
            case .release: GHOSTTY_KEY_ACTION_RELEASE
            case .repeatPress: GHOSTTY_KEY_ACTION_REPEAT
            }
            try vt(ghostty_key_event_set_action(keyEvent, action), "key_event_set_action")
            try vt(ghostty_key_event_set_key(keyEvent, input.key), "key_event_set_key")
            try vt(ghostty_key_event_set_mods(keyEvent, input.mods), "key_event_set_mods")
            try vt(ghostty_key_event_set_consumed_mods(keyEvent, input.consumedMods),
                   "key_event_set_consumed_mods")
            try vt(ghostty_key_event_set_composing(keyEvent, input.composing), "key_event_set_composing")
            try vt(ghostty_key_event_set_unshifted_codepoint(keyEvent, input.unshifted),
                   "key_event_set_unshifted_codepoint")
            // The event borrows the text, so encode while the bytes are alive.
            let text = Array(input.text.utf8)
            var out = [UInt8](repeating: 0, count: 128)
            var written = 0
            try text.withUnsafeBufferPointer { buf in
                let utf8 = GhosttyString(ptr: buf.baseAddress, len: buf.count)
                try vt(ghostty_key_event_set_utf8(keyEvent, utf8), "key_event_set_utf8")
                var status = ghostty_key_encoder_encode(keyEncoder, keyEvent, &out, out.count, &written)
                if status == GHOSTTY_OUT_OF_SPACE, written > out.count {
                    out = [UInt8](repeating: 0, count: written)
                    status = ghostty_key_encoder_encode(keyEncoder, keyEvent, &out, out.count, &written)
                }
                try vt(ghostty_key_event_set_utf8(keyEvent, GhosttyString(ptr: nil, len: 0)), "key_event_set_utf8")
                try vt(status, "key_encoder_encode")
            }
            return Array(out[0..<written])
        }
    }

    // MARK: Mouse

    /// Whether the program gets the mouse. The terminal's own flag stays on while any tracking mode is set, but a
    /// program that resets one of 2 modes ends its tracking. Only the encoder follows that, and every tracking mode
    /// reports a left press.
    func tracksMouse() throws -> Bool {
        try core.perform { t in
            try vt(ghostty_mouse_encoder_set_from_terminal(trackingEncoder, t), "mouse_encoder_set_from_terminal")
            var out = [UInt8](repeating: 0, count: 64), written = 0
            try vt(ghostty_mouse_encoder_encode(trackingEncoder, trackingPress, &out, out.count, &written),
                   "mouse_encoder_encode")
            return written > 0
        }
    }

    func encode(_ input: MouseInput, geometry g: Geometry) throws -> [UInt8] {
        try core.perform { t in
            try vt(ghostty_mouse_encoder_set_from_terminal(mouseEncoder, t), "mouse_encoder_set_from_terminal")
            var size = GhosttyMouseEncoderSize()
            size.size = MemoryLayout<GhosttyMouseEncoderSize>.size
            let area = area(g)
            size.screen_width = area.width
            size.screen_height = area.height
            size.padding_left = area.left
            size.padding_top = area.top
            // The encoder divides what the padding leaves into cells, so the rest is padding too.
            size.padding_right = area.width - min(area.width, area.left + g.widthPixels)
            size.padding_bottom = area.height - min(area.height, area.top + g.heightPixels)
            size.cell_width = g.cellWidth
            size.cell_height = g.cellHeight
            try vt(ghostty_mouse_encoder_set(mouseEncoder, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size),
                   "mouse_encoder_set(SIZE)")
            var pressed = input.anyButtonPressed
            try vt(ghostty_mouse_encoder_set(mouseEncoder, GHOSTTY_MOUSE_ENCODER_OPT_ANY_BUTTON_PRESSED, &pressed),
                   "mouse_encoder_set(ANY_BUTTON_PRESSED)")
            let action: GhosttyMouseAction = switch input.action {
            case .press: GHOSTTY_MOUSE_ACTION_PRESS
            case .release: GHOSTTY_MOUSE_ACTION_RELEASE
            case .motion: GHOSTTY_MOUSE_ACTION_MOTION
            }
            try vt(ghostty_mouse_event_set_action(mouseEvent, action), "mouse_event_set_action")
            if let button = input.button {
                try vt(ghostty_mouse_event_set_button(mouseEvent, GhosttyMouseButton(rawValue: button)),
                       "mouse_event_set_button")
            } else {
                try vt(ghostty_mouse_event_clear_button(mouseEvent), "mouse_event_clear_button")
            }
            try vt(ghostty_mouse_event_set_mods(mouseEvent, input.mods), "mouse_event_set_mods")
            try vt(ghostty_mouse_event_set_position(mouseEvent, GhosttyMousePosition(x: input.x, y: input.y)),
                   "mouse_event_set_position")
            var out = [UInt8](repeating: 0, count: 64)
            var written = 0
            try vt(ghostty_mouse_encoder_encode(mouseEncoder, mouseEvent, &out, out.count, &written),
                   "mouse_encoder_encode")
            return Array(out[0..<written])
        }
    }

    // MARK: Focus

    /// Focus has no encoder: report only while mode 1004 is on (guide-input).
    func encodeFocus(_ gained: Bool) throws -> [UInt8] {
        guard try core.mode(ghostty_mode_new(1004, false)) else { return [] }
        var out = [UInt8](repeating: 0, count: 8)
        var written = 0
        try vt(ghostty_focus_encode(gained ? GHOSTTY_FOCUS_GAINED : GHOSTTY_FOCUS_LOST, &out, out.count, &written),
               "focus_encode")
        return Array(out[0..<written])
    }

    // MARK: Paste

    /// guide-input, Paste: the terminal frames the text for its modes and
    /// writes it through the write_pty effect.
    /// Text for the program. Only a paste of a clipboard can be an event, and `pasteEvent` sends that.
    func paste(_ text: String, allowUnsafe: Bool) throws -> PasteOutcome {
        let outcome = try paste(Array(text.utf8), types: ["text/plain"], from: GHOSTTY_CLIPBOARD_LOCATION_STANDARD,
                                source: GHOSTTY_PASTE_SOURCE_TEXT, allowUnsafe: allowUnsafe)
        guard outcome != nil else { throw VTError.host("The terminal accepted the paste but sent no text") }
        return outcome == true ? .pasted : .needsConfirmation
    }

    /// Give a program in mode 5522 the types of a clipboard. It reads the ones it wants with the password of the event.
    func pasteEvent(_ types: [String], from location: GhosttyClipboardLocation) throws {
        _ = try paste([], types: types, from: location, source: GHOSTTY_PASTE_SOURCE_CLIPBOARD, allowUnsafe: true)
    }

    /// False when the text needs the person's answer, and nil when nothing was sent.
    private func paste(_ bytes: [UInt8], types: [String], from location: GhosttyClipboardLocation,
                       source kind: GhosttyPasteSource, allowUnsafe: Bool) throws -> Bool? {
        let source = PasteSource(bytes), names = types.map { ContiguousArray($0.utf8) }
        let (result, pasted) = core.perform { t in
            withExtendedLifetime(source) {
                ContiguousArray(names.joined()).withUnsafeBufferPointer { text -> (GhosttyResult, Bool) in
                    var start = 0
                    let mimes = names.map { name in
                        defer { start += name.count }
                        return GhosttyString(ptr: text.baseAddress.map { $0 + start }, len: name.count)
                    }
                    return mimes.withUnsafeBufferPointer { mimes in
                        var p = GhosttyPaste()
                        p.size = MemoryLayout<GhosttyPaste>.size
                        p.location = location
                        p.source = kind
                        p.mimes = mimes.baseAddress
                        p.mimes_len = mimes.count
                        p.reader = GhosttyMimeReader(read: readPaste, userdata: Unmanaged.passUnretained(source).toOpaque())
                        p.allow_unsafe = allowUnsafe
                        var pasted = false
                        return (ghostty_terminal_paste(t, &p, &pasted), pasted)
                    }
                }
            }
        }
        if result == GHOSTTY_REJECTED { return false }
        try vt(result, "terminal_paste")
        return pasted ? true : nil
    }

    // MARK: Selection gesture

    func area(_ g: Geometry) -> PaneArea {
        area ?? PaneArea(width: g.widthPixels, height: g.heightPixels, left: 0, top: 0)
    }

    /// Feed one pointer event to the selection gesture (guide-selection). The
    /// gesture decides click counts, word and line behavior, drag and
    /// autoscroll; the pane installs the selection it returns.
    func gesture(_ kind: GestureKind, x: Double, y: Double, mods: UInt16 = 0, timeNs: UInt64,
                 geometry g: Geometry) throws -> GhosttySelection? {
        try core.perform { t in
            let area = area(g)
            let type: GhosttySelectionGestureEventType = switch kind {
            case .press: GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_PRESS
            case .drag: GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_DRAG
            case .release: GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_RELEASE
            case .autoscrollTick: GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_AUTOSCROLL_TICK
            case .deepPress: GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_DEEP_PRESS
            }
            var event: GhosttySelectionGestureEvent?
            try vt(ghostty_selection_gesture_event_new(nil, &event, type), "selection_gesture_event_new")
            defer { ghostty_selection_gesture_event_free(event) }
            let cell = cell(x: x, y: y, g)
            // A tick names its cell after the scroll, and a deep press takes the cell of the press.
            if kind != .autoscrollTick && kind != .deepPress {
                var ref = try core.gridRef(x: cell.x, y: cell.y)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REF, &ref),
                       "gesture_event_set(REF)")
            }
            // Position is valid for PRESS, DRAG and AUTOSCROLL_TICK only.
            if kind != .release && kind != .deepPress {
                var pos = GhosttySurfacePosition(x: x, y: y)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_POSITION, &pos),
                       "gesture_event_set(POSITION)")
            }
            // The press time, interval and distance let the gesture count
            // repeat clicks; the headers document no default for either limit,
            // so the host states both.
            if kind == .press {
                var time = timeNs
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_TIME_NS, &time),
                       "gesture_event_set(TIME_NS)")
                var interval = settings.clickIntervalNs
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REPEAT_INTERVAL_NS,
                                                           &interval), "gesture_event_set(REPEAT_INTERVAL_NS)")
                var distance = Double(g.cellWidth)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REPEAT_DISTANCE,
                                                           &distance), "gesture_event_set(REPEAT_DISTANCE)")
                let output = mods & UInt16(GHOSTTY_MODS_CTRL | GHOSTTY_MODS_SUPER) != 0
                var behaviors = GhosttySelectionGestureBehaviors(
                    single_click: GHOSTTY_SELECTION_GESTURE_BEHAVIOR_CELL,
                    double_click: GHOSTTY_SELECTION_GESTURE_BEHAVIOR_WORD,
                    triple_click: output ? GHOSTTY_SELECTION_GESTURE_BEHAVIOR_OUTPUT
                        : GHOSTTY_SELECTION_GESTURE_BEHAVIOR_LINE)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_BEHAVIORS,
                                                           &behaviors), "gesture_event_set(BEHAVIORS)")
            }
            if kind != .release, let words = settings.wordBoundaries {
                try words.withUnsafeBufferPointer { buf in
                    var codepoints = GhosttyCodepoints(ptr: buf.baseAddress, len: buf.count)
                    try vt(ghostty_selection_gesture_event_set(
                        event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_WORD_BOUNDARY_CODEPOINTS, &codepoints),
                        "gesture_event_set(WORD_BOUNDARY_CODEPOINTS)")
                }
            }
            // Drag geometry is accepted only for DRAG and AUTOSCROLL_TICK.
            if kind == .drag || kind == .autoscrollTick {
                var geometry = GhosttySelectionGestureGeometry(columns: UInt32(g.cols), cell_width: g.cellWidth,
                                                               padding_left: area.left, screen_height: area.height)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_GEOMETRY,
                                                           &geometry), "gesture_event_set(GEOMETRY)")
                var rectangle = mods & UInt16(GHOSTTY_MODS_ALT) != 0
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_RECTANGLE,
                                                           &rectangle), "gesture_event_set(RECTANGLE)")
            }
            if kind == .autoscrollTick {
                var vp = GhosttyPointCoordinate(x: cell.x, y: cell.y)
                try vt(ghostty_selection_gesture_event_set(event, GHOSTTY_SELECTION_GESTURE_EVENT_OPT_VIEWPORT, &vp),
                       "gesture_event_set(VIEWPORT)")
            }
            var selection = GhosttySelection()
            return try vtValue(ghostty_selection_gesture_event(gesture, t, event, &selection),
                               "selection_gesture_event") ? selection : nil
        }
    }

    func resetGesture() {
        core.perform { t in ghostty_selection_gesture_reset(gesture, t) }
    }

    /// The cell of the press that started the gesture, or nil when it is not on the active screen.
    func gestureAnchor() throws -> GhosttyGridRef? {
        try core.perform { t in
            var ref = GhosttyGridRef()
            return try vtValue(ghostty_selection_gesture_get(gesture, t, GHOSTTY_SELECTION_GESTURE_DATA_ANCHOR, &ref),
                               "selection_gesture_get(ANCHOR)") ? ref : nil
        }
    }

    /// Whether the pointer left the cell of the press.
    func gestureDragged() throws -> Bool {
        try core.perform { t in
            var dragged = false
            return try vtValue(ghostty_selection_gesture_get(gesture, t, GHOSTTY_SELECTION_GESTURE_DATA_DRAGGED, &dragged),
                               "selection_gesture_get(DRAGGED)") && dragged
        }
    }

    func gestureAutoscrolls() throws -> Bool {
        try core.perform { t in
            var direction = GHOSTTY_SELECTION_GESTURE_AUTOSCROLL_NONE
            try vt(ghostty_selection_gesture_get(gesture, t, GHOSTTY_SELECTION_GESTURE_DATA_AUTOSCROLL, &direction),
                   "selection_gesture_get(AUTOSCROLL)")
            return direction != GHOSTTY_SELECTION_GESTURE_AUTOSCROLL_NONE
        }
    }

    func gestureClickCount() throws -> Int {
        try core.perform { t in
            var count: UInt8 = 0
            guard try vtValue(ghostty_selection_gesture_get(gesture, t, GHOSTTY_SELECTION_GESTURE_DATA_CLICK_COUNT,
                                                            &count), "selection_gesture_get(CLICK_COUNT)")
            else { return 0 }
            return Int(count)
        }
    }
}

/// The text a paste offers; the pane never reads the system pasteboard.
private final class PasteSource {
    let bytes: [UInt8]
    init(_ bytes: [UInt8]) { self.bytes = bytes }
}

private let readPaste: GhosttyMimeReaderFn = { userdata, _, writer in
    let source = Unmanaged<PasteSource>.fromOpaque(userdata!).takeUnretainedValue()
    return source.bytes.withUnsafeBufferPointer { writer.write(writer.userdata, $0.baseAddress, $0.count) }
}
