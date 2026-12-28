// The terminal inspector's panels "Terminal" and "Screen" (src/inspector/widgets/terminal.zig and screen.zig).
import Foundation
import GhosttyVt

/// One reading of the terminal's state. Nothing here is kept while no inspector is open.
public struct InspectorSnapshot: Sendable, Equatable {
    /// Counted from zero, both ends included.
    public struct Margins: Sendable, Equatable {
        public var top = 0, bottom = 0, left = 0, right = 0
    }

    public struct Mouse: Sendable, Equatable {
        public var event = "none", format = "x10", shape = ""
        /// Nil while the program has not chosen.
        public var shiftCapture: Bool?
    }

    /// A color that a program can replace.
    public struct Replaceable: Sendable, Equatable {
        public var program: RGB?, configured: RGB?
    }

    public struct Mode: Sendable, Equatable {
        public let label: String, name: String
        public var isOn: Bool
    }

    public enum StyleColor: Sendable, Equatable {
        case none, palette(UInt8), rgb(RGB)
    }

    public struct Style: Sendable, Equatable {
        public var foreground = StyleColor.none, background = StyleColor.none, underlineColor = StyleColor.none
        public var underline: String?
        public var attributes: [String] = []
    }

    /// The place counts from zero in the active area.
    public struct Cursor: Sendable, Equatable {
        public var x = 0, y = 0
        public var style = Style()
        public var link: String?
        public var pendingWrap = false, protected = false
    }

    public struct Keyboard: Sendable, Equatable {
        public var kittyFlags: [String] = []
        public var modifyOtherKeys = false
    }

    public struct Prompt: Sendable, Equatable {
        public var seen = false
        public var click: String?
    }

    /// The library lists placements and not images, so an image without a placement is not counted.
    public struct Images: Sendable, Equatable {
        public var placed = 0, placements = 0
        public var limit: UInt64 = 0
    }

    public var workingDirectory = ""
    public var columns = 0, rows = 0, width = 0, height = 0
    public var margins = Margins()
    public var mouse = Mouse()
    public var foreground = Replaceable(), background = Replaceable(), cursorColor = Replaceable()
    public var palette: [RGB] = []
    public var modes: [Mode] = []
    public var screen = ""
    public var cursor = Cursor()
    public var keyboard = Keyboard()
    public var prompt = Prompt()
    public var images = Images()
}

extension TerminalCore {
    /// Reads only: nothing is written to the terminal, so a sequence that is half parsed stays as it is.
    func inspect() throws -> InspectorSnapshot {
        try perform { t in
            var state = InspectorSnapshot()
            state.workingDirectory = try string(GHOSTTY_TERMINAL_DATA_PWD, "terminal_get(PWD)")
            state.columns = Int(geometry.cols)
            state.rows = Int(geometry.rows)
            state.width = Int(geometry.widthPixels)
            state.height = Int(geometry.heightPixels)
            state.screen = try onAlternateScreen() ? "alternate" : "primary"
            let pen = PenState(try restoringSequences())
            state.margins = pen.margins(columns: state.columns, rows: state.rows)
            state.mouse = try MouseReports(t).mouse
            state.mouse.shape = try pointerShape()
            state.mouse.shiftCapture = try flag(GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE)
            try readColors(into: &state)
            state.modes = try InspectorSnapshot.modeNames.map { mode in
                .init(label: (mode.ansi ? "" : "?") + String(mode.value), name: mode.name,
                      isOn: try self.mode(ghostty_mode_new(mode.value, mode.ansi)))
            }
            state.cursor = try cursor(link: pen.link, protected: pen.protected)
            state.keyboard = try keyboard()
            state.prompt = .init(seen: try promptIsMarked(), click: prompts.way.map(\.inspected))
            state.images = try images()
            return state
        }
    }

    func value<T>(_ data: GhosttyTerminalData, _ initial: T) throws -> T? {
        try perform { t in
            var value = initial
            let status = withUnsafeMutablePointer(to: &value) { ghostty_terminal_get(t, data, $0) }
            return try vtValue(status, "terminal_get(\(data.rawValue))") ? value : nil
        }
    }

    /// The sequences that set the margins, and the link and protection of new text, again. The formatter
    /// writes the selected text before them, so one cell is formatted twice.
    private func restoringSequences() throws -> String {
        try perform { t in
            var formatter: GhosttyFormatter?
            try vt(ghostty_formatter_terminal_new(nil, &formatter, t), "formatter_terminal_new")
            defer { ghostty_formatter_free(formatter) }
            var emit = GHOSTTY_FORMATTER_FORMAT_VT
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EMIT, &emit), "formatter_set(EMIT)")
            let first = try gridRef(x: 0, y: 0, tag: GHOSTTY_POINT_TAG_ACTIVE)
            var cell = GhosttySelection(start: first, end: first, rectangle: false)
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &cell), "formatter_set(SELECTION)")
            func output(_ extras: Int32) throws -> String.UTF8View {
                var extras = GhosttyFormatterExtras(extras)
                try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EXTRAS, &extras), "formatter_set(EXTRAS)")
                var bytes: UnsafeMutablePointer<UInt8>?
                var count = 0
                try vt(ghostty_formatter_format_alloc(formatter, nil, &bytes, &count), "formatter_format_alloc")
                defer { ghostty_free(nil, bytes, count) }
                return String(decoding: UnsafeBufferPointer(start: bytes, count: count), as: UTF8.self).utf8
            }
            let all = try output(Int32(GHOSTTY_FORMATTER_EXTRA_SCROLLING_REGION | GHOSTTY_FORMATTER_EXTRA_HYPERLINK
                | GHOSTTY_FORMATTER_EXTRA_PROTECTION))
            return String(decoding: all.dropFirst(try output(0).count), as: UTF8.self)
        }
    }

    private func readColors(into state: inout InspectorSnapshot) throws {
        func color(_ now: GhosttyTerminalData, _ configured: GhosttyTerminalData) throws -> InspectorSnapshot.Replaceable {
            let now = try value(now, GhosttyColorRgb()).map(RGB.init), configured = try value(configured, GhosttyColorRgb()).map(RGB.init)
            return .init(program: now == configured ? nil : now, configured: configured)
        }
        state.foreground = try color(GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND_DEFAULT)
        state.background = try color(GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND_DEFAULT)
        state.cursorColor = try color(GHOSTTY_TERMINAL_DATA_COLOR_CURSOR, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR_DEFAULT)
        var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
        try perform { t in
            try palette.withUnsafeMutableBufferPointer {
                try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE, $0.baseAddress), "terminal_get(COLOR_PALETTE)")
            }
        }
        state.palette = palette.map(RGB.init)
    }

    private func cursor(link: String?, protected: Bool) throws -> InspectorSnapshot.Cursor {
        .init(x: Int(try value(GHOSTTY_TERMINAL_DATA_CURSOR_X, UInt16()) ?? 0),
              y: Int(try value(GHOSTTY_TERMINAL_DATA_CURSOR_Y, UInt16()) ?? 0),
              style: .init(try value(GHOSTTY_TERMINAL_DATA_CURSOR_SGR_STYLE, GhosttyStyle()) ?? GhosttyStyle()),
              link: link, pendingWrap: try flag(GHOSTTY_TERMINAL_DATA_CURSOR_PENDING_WRAP) == true, protected: protected)
    }

    private func keyboard() throws -> InspectorSnapshot.Keyboard {
        let flags = try value(GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, UInt8()) ?? 0
        // terminal/kitty/key.zig Flags, from the lowest bit.
        let names = ["disambiguate", "report_events", "report_alternates", "report_all", "report_associated"]
        return .init(kittyFlags: names.enumerated().filter { flags & 1 << $0.offset != 0 }.map(\.element),
                     modifyOtherKeys: try flag(GHOSTTY_TERMINAL_DATA_MODIFY_OTHER_KEYS_STATE_2) == true)
    }

    private func promptIsMarked() throws -> Bool {
        for y in 0..<UInt32(geometry.rows) {
            var ref = try gridRef(x: 0, y: y, tag: GHOSTTY_POINT_TAG_ACTIVE), row = GhosttyRow()
            var kind = GHOSTTY_ROW_SEMANTIC_NONE
            try vt(ghostty_grid_ref_row(&ref, &row), "grid_ref_row")
            try vt(ghostty_row_get(row, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &kind), "row_get(SEMANTIC_PROMPT)")
            if kind != GHOSTTY_ROW_SEMANTIC_NONE { return true }
        }
        return false
    }

    private func images() throws -> InspectorSnapshot.Images {
        guard let limit = try value(GHOSTTY_TERMINAL_DATA_KITTY_IMAGE_STORAGE_LIMIT, UInt64()),
              let graphics = try value(GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, GhosttyKittyGraphics?.none) else { return .init() }
        var iterator: GhosttyKittyGraphicsPlacementIterator?
        try vt(ghostty_kitty_graphics_placement_iterator_new(nil, &iterator), "kitty_graphics_placement_iterator_new")
        defer { ghostty_kitty_graphics_placement_iterator_free(iterator) }
        try vt(ghostty_kitty_graphics_get(graphics, GHOSTTY_KITTY_GRAPHICS_DATA_PLACEMENT_ITERATOR, &iterator),
               "kitty_graphics_get(PLACEMENT_ITERATOR)")
        var found: Set<UInt32> = [], placements = 0
        while ghostty_kitty_graphics_placement_next(iterator) {
            var id: UInt32 = 0
            try vt(ghostty_kitty_graphics_placement_get(iterator, GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_IMAGE_ID, &id),
                   "kitty_graphics_placement_get(IMAGE_ID)")
            found.insert(id)
            placements += 1
        }
        return .init(placed: found.count, placements: placements, limit: limit)
    }
}

/// The formatter's restoring sequences, in the form terminal/formatter.zig writes them.
private struct PenState {
    private var topBottom: (Int, Int)?, leftRight: (Int, Int)?
    private(set) var link: String?
    private(set) var protected = false

    init(_ output: String) {
        for piece in output.split(separator: "\u{1b}") {
            if piece.hasPrefix("]8;") {
                // The address may hold a semicolon, the options may not.
                let address = piece.dropFirst(3).drop { $0 != ";" }.dropFirst()
                link = address.isEmpty ? link : String(address)
            } else if piece == "[1\"q" {
                protected = true
            } else if piece.hasPrefix("["), let end = piece.last, end == "r" || end == "s" {
                let numbers = piece.dropFirst().dropLast().split(separator: ";").compactMap { Int($0) }
                guard numbers.count == 2 else { continue }
                if end == "r" { topBottom = (numbers[0], numbers[1]) } else { leftRight = (numbers[0], numbers[1]) }
            }
        }
    }

    func margins(columns: Int, rows: Int) -> InspectorSnapshot.Margins {
        let (top, bottom) = topBottom ?? (1, rows), (left, right) = leftRight ?? (1, columns)
        return .init(top: top - 1, bottom: bottom - 1, left: left - 1, right: right - 1)
    }
}

/// The library does not name the mouse events and format that are on, so its encoder is asked for reports.
private final class MouseReports {
    private let encoder: GhosttyMouseEncoder
    private let event: GhosttyMouseEvent

    init(_ terminal: GhosttyTerminal) throws {
        var encoder: GhosttyMouseEncoder?, event: GhosttyMouseEvent?
        try vt(ghostty_mouse_encoder_new(nil, &encoder), "mouse_encoder_new")
        try vt(ghostty_mouse_event_new(nil, &event), "mouse_event_new")
        guard let encoder, let event else { throw VTError.host("encoder handles missing") }
        (self.encoder, self.event) = (encoder, event)
        try vt(ghostty_mouse_encoder_set_from_terminal(encoder, terminal), "mouse_encoder_set_from_terminal")
        var size = GhosttyMouseEncoderSize()
        size.size = MemoryLayout<GhosttyMouseEncoderSize>.size
        (size.screen_width, size.screen_height, size.cell_width, size.cell_height) = (2000, 160, 8, 16)
        try vt(ghostty_mouse_encoder_set(encoder, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, &size), "mouse_encoder_set(SIZE)")
    }

    deinit {
        ghostty_mouse_event_free(event)
        ghostty_mouse_encoder_free(encoder)
    }

    var mouse: InspectorSnapshot.Mouse {
        get throws {
            var event = "none"
            // Each kind of event also reports what the kinds after it report.
            for (name, action, button) in [("any", GHOSTTY_MOUSE_ACTION_MOTION, false), ("button", GHOSTTY_MOUSE_ACTION_MOTION, true),
                                           ("normal", GHOSTTY_MOUSE_ACTION_RELEASE, true), ("x10", GHOSTTY_MOUSE_ACTION_PRESS, true)]
            where try !report(action, button: button).isEmpty {
                event = name
                break
            }
            var any = GHOSTTY_MOUSE_TRACKING_ANY
            try vt(ghostty_mouse_encoder_set(encoder, GHOSTTY_MOUSE_ENCODER_OPT_EVENT, &any), "mouse_encoder_set(EVENT)")
            return .init(event: event, format: try format())
        }
    }

    /// Column 101 takes 1 byte in the X10 format and 2 in the UTF-8 one; its pixel is another number.
    private func format() throws -> String {
        let bytes = try report(GHOSTTY_MOUSE_ACTION_PRESS, button: true)
        let text = String(decoding: bytes, as: UTF8.self)
        if text.hasPrefix("\u{1b}[<") { return text.contains(";101;") ? "sgr" : "sgr_pixels" }
        if text.hasPrefix("\u{1b}[M") { return bytes.count == 6 ? "x10" : "utf8" }
        return "urxvt"
    }

    private func report(_ action: GhosttyMouseAction, button: Bool) throws -> [UInt8] {
        var pressed = button
        try vt(ghostty_mouse_encoder_set(encoder, GHOSTTY_MOUSE_ENCODER_OPT_ANY_BUTTON_PRESSED, &pressed),
               "mouse_encoder_set(ANY_BUTTON_PRESSED)")
        try vt(ghostty_mouse_event_set_action(event, action), "mouse_event_set_action")
        try vt(button ? ghostty_mouse_event_set_button(event, GHOSTTY_MOUSE_BUTTON_LEFT) : ghostty_mouse_event_clear_button(event),
               "mouse_event_set_button")
        try vt(ghostty_mouse_event_set_position(event, GhosttyMousePosition(x: 804, y: 8)), "mouse_event_set_position")
        var out = [UInt8](repeating: 0, count: 64), written = 0
        try vt(ghostty_mouse_encoder_encode(encoder, event, &out, out.count, &written), "mouse_encoder_encode")
        return Array(out[0..<written])
    }
}

private extension PromptClicks.Way {
    var inspected: String {
        switch self {
        case .arrows: "arrow keys"
        case .press(let relative): "click_events=" + (relative ? "relative" : "absolute")
        }
    }
}

extension RGB {
    init(_ color: GhosttyColorRgb) { self.init(color.r, color.g, color.b) }
}

extension InspectorSnapshot.Style {
    init(_ style: GhosttyStyle) {
        foreground = .init(style.fg_color)
        background = .init(style.bg_color)
        underlineColor = .init(style.underline_color)
        let underlines = [nil, "single", "double", "curly", "dotted", "dashed"]
        let line = Int(StyleBit.underline(style.flags))
        underline = underlines.indices.contains(line) ? underlines[line] : nil
        let names = [("bold", StyleBit.bold), ("italic", StyleBit.italic), ("faint", StyleBit.faint), ("blink", StyleBit.blink),
                     ("inverse", StyleBit.inverse), ("invisible", StyleBit.invisible),
                     ("strikethrough", StyleBit.strikethrough), ("overline", StyleBit.overline)]
        attributes = names.filter { style.flags & $0.1 != 0 }.map(\.0)
    }
}

extension InspectorSnapshot.StyleColor {
    init(_ color: GhosttyStyleColor) {
        switch UInt32(color.tag) {
        case UInt32(GHOSTTY_STYLE_COLOR_PALETTE.rawValue): self = .palette(color.value.palette)
        case UInt32(GHOSTTY_STYLE_COLOR_RGB.rawValue): self = .rgb(RGB(color.value.rgb))
        default: self = .none
        }
    }
}

private extension InspectorSnapshot {
    /// terminal/modes.zig entries, and the library's own mode 9001.
    static let modeNames: [(value: UInt16, ansi: Bool, name: String)] = [
        (2, true, "disable_keyboard"), (4, true, "insert"), (12, true, "send_receive_mode"), (20, true, "linefeed"),
        (1, false, "cursor_keys"), (3, false, "132_column"), (4, false, "slow_scroll"), (5, false, "reverse_colors"),
        (6, false, "origin"), (7, false, "wraparound"), (8, false, "autorepeat"), (9, false, "mouse_event_x10"),
        (12, false, "cursor_blinking"), (25, false, "cursor_visible"), (40, false, "enable_mode_3"),
        (45, false, "reverse_wrap"), (47, false, "alt_screen_legacy"), (66, false, "keypad_keys"),
        (67, false, "backarrow_key_mode"), (69, false, "enable_left_and_right_margin"),
        (1000, false, "mouse_event_normal"), (1002, false, "mouse_event_button"), (1003, false, "mouse_event_any"),
        (1004, false, "focus_event"), (1005, false, "mouse_format_utf8"), (1006, false, "mouse_format_sgr"),
        (1007, false, "mouse_alternate_scroll"), (1015, false, "mouse_format_urxvt"),
        (1016, false, "mouse_format_sgr_pixels"), (1035, false, "ignore_keypad_with_numlock"),
        (1036, false, "alt_esc_prefix"), (1039, false, "alt_sends_escape"), (1045, false, "reverse_wrap_extended"),
        (1047, false, "alt_screen"), (1048, false, "save_cursor"), (1049, false, "alt_screen_save_cursor_clear_enter"),
        (2004, false, "bracketed_paste"), (2026, false, "synchronized_output"), (2027, false, "grapheme_cluster"),
        (2031, false, "report_color_scheme"), (2033, false, "report_visibility"), (2048, false, "in_band_size_reports"),
        (5522, false, "kitty_paste_events"), (9001, false, "win32_input")
    ]
}
