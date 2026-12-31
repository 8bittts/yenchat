// The terminal handle and the one serial queue that owns it. The library
// creates no threads and calls on one handle are never thread-safe
// (conventions: Threads), so every call on the terminal, on a handle borrowed
// from it, and on the encoders and gesture that read it runs on `queue`.
import Dispatch
import Foundation
import GhosttyVt

/// The pane's grid and pixel geometry, owned by the terminal queue.
public struct Geometry: Sendable, Equatable {
    public var cols: UInt16
    public var rows: UInt16
    public var cellWidth: UInt32
    public var cellHeight: UInt32
    public internal(set) var revision: UInt64 = 0

    public init(cols: UInt16, rows: UInt16, cellWidth: UInt32, cellHeight: UInt32) {
        self.cols = cols
        self.rows = rows
        self.cellWidth = cellWidth
        self.cellHeight = cellHeight
    }

    public var widthPixels: UInt32 { UInt32(cols) * cellWidth }
    public var heightPixels: UInt32 { UInt32(rows) * cellHeight }
}

/// Scrollback limits. The library's default keeps about one page
/// (guide-scrollback: Limits), so the pane always sets both explicitly.
public struct ScrollbackLimits: Sendable, Equatable {
    public var maxBytes: Int
    public var maxLines: Int?

    public init(maxBytes: Int, maxLines: Int?) {
        self.maxBytes = maxBytes
        self.maxLines = maxLines
    }

    /// Ten million bytes, the reference's `scrollback-limit` default.
    public static let reference = ScrollbackLimits(maxBytes: 10_000_000, maxLines: nil)
}

/// The library's memory report for one terminal (guide-scrollback: Memory use).
public struct MemoryReport: Sendable, Equatable {
    public let residentBytes: UInt64
    public let virtualBytes: UInt64
    public let imageBytes: UInt64
    public let compressionSupported: Bool
    public let compressedPages: UInt64
}

final class TerminalCore: @unchecked Sendable {
    let queue: DispatchQueue
    private let key = DispatchSpecificKey<UInt8>()
    // Owned by `queue`.
    private let handle: GhosttyTerminal
    private(set) var geometry: Geometry
    /// A search can span a soft wrap outside the visible rows, so even a write without visible damage counts.
    private(set) var viewportRevision: UInt64 = 0
    var selectionColors = SelectionColors()
    var cursorColors = CursorColors()
    var paint = PaintSettings()
    /// What the terminal's USERDATA points at. A pty reader that is still
    /// handing the terminal bytes keeps the terminal alive past its pane, and
    /// the callbacks read this object then, so the terminal owns it.
    private var callbackContext: AnyObject?
    /// True while ghostty_terminal_vt_write() runs; owned by `queue`.
    private var writing = false
    /// Runs on `queue` after the host changed the selection.
    var selectionChanged: (() -> Void)?
    /// Runs on `queue` after each write, when no callback of that write can follow.
    var written: (() -> Void)?
    let prompts = PromptClicks()
    let passwords = ClipboardPasswords()
    private(set) lazy var compression = HistoryCompression(core: self)
    /// Work that waits until the program's present sequence is complete; owned by `queue`.
    private var groundWork: [() -> Void] = []
    /// Writes refused because a callback made them from inside a write; a
    /// callback must never write to its own terminal (guide-effects).
    private(set) var refusedNestedWrites = 0

    init(geometry: Geometry, scrollback: ScrollbackLimits, label: String) throws {
        queue = DispatchQueue(label: "yen-vt.terminal.\(label)")
        queue.setSpecific(key: key, value: 1)
        var made: GhosttyTerminal?
        try vt(ghostty_terminal_new(PageAllocator.shared, &made, geometry.cols, geometry.rows), "terminal_new")
        guard let made else { throw VTError.host("Terminal creation returned no handle") }
        handle = made
        self.geometry = geometry
        try queue.sync {
            try vt(ghostty_terminal_resize(handle, geometry.cols, geometry.rows, geometry.cellWidth,
                                           geometry.cellHeight), "terminal_resize")
            try applyScrollback(scrollback)
        }
    }

    deinit {
        // Free on the owning queue; nothing else holds the handle by now.
        // A timer on that queue can hold the last reference.
        let h = handle
        if isOnQueue { return ghostty_terminal_free(h) }
        queue.sync { ghostty_terminal_free(h) }
    }

    var isOnQueue: Bool { DispatchQueue.getSpecific(key: key) != nil }

    /// Keep `context` alive until the terminal is freed.
    func own(callbackContext context: AnyObject) {
        perform { _ in callbackContext = context }
    }

    /// Run `body` on the terminal queue, synchronously. Re-entrant: on the
    /// queue already, it runs inline.
    func perform<T>(_ body: (GhosttyTerminal) throws -> T) rethrows -> T {
        if isOnQueue { return try body(handle) }
        return try queue.sync { try body(handle) }
    }

    /// The handle, only for a caller that is already on the terminal queue.
    /// Any other thread gets `VTError.offExecutor` instead of a race.
    func onQueue<T>(_ call: String, _ body: (GhosttyTerminal) throws -> T) throws -> T {
        guard isOnQueue else { throw VTError.offExecutor(call: call) }
        return try body(handle)
    }

    // MARK: Output

    /// Feed program output to the parser. Effect callbacks run inside this
    /// call, on this queue; a write a callback makes is refused and counted.
    func write(_ bytes: UnsafeRawBufferPointer) {
        guard bytes.count > 0 else { return }
        perform { t in
            guard !writing else {
                refusedNestedWrites += 1
                return
            }
            viewportRevision &+= 1
            writing = true
            passwords.feed(bytes, to: t)
            writing = false
            written?()
            prompts.wrote(bytes, complete: (try? flag(GHOSTTY_TERMINAL_DATA_VT_GROUND)) == true)
            if !groundWork.isEmpty { runGroundWork() }
            compression.wake()
        }
    }

    /// Run `work` at once, or after the write that completes a sequence the program is in the middle of.
    func atGround(_ work: @escaping () -> Void) {
        perform { _ in
            groundWork.append(work)
            runGroundWork()
        }
    }

    private func runGroundWork() {
        guard (try? flag(GHOSTTY_TERMINAL_DATA_VT_GROUND)) == true else { return }
        let work = groundWork
        groundWork = []
        for work in work { work() }
    }

    func write(_ bytes: [UInt8]) {
        bytes.withUnsafeBytes { write($0) }
    }

    func reset() {
        perform { t in
            viewportRevision &+= 1
            ghostty_terminal_reset(t)
        }
    }

    // MARK: Size and scrollback

    func resize(_ g: Geometry) throws {
        try perform { t in
            viewportRevision &+= 1
            try vt(ghostty_terminal_resize(t, g.cols, g.rows, g.cellWidth, g.cellHeight), "terminal_resize")
            geometry = g
            compression.wake()
        }
    }

    func applyScrollback(_ limits: ScrollbackLimits) throws {
        /// Only SIZE_MAX removes a limit.
        func size(_ limit: Int?) -> UInt { limit.flatMap { $0 == .max ? nil : UInt(bitPattern: $0) } ?? .max }
        try perform { t in
            viewportRevision &+= 1
            var bytes = size(limits.maxBytes)
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES, &bytes),
                   "terminal_set(SCROLLBACK_MAX_BYTES)")
            var lines = size(limits.maxLines)
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES, &lines),
                   "terminal_set(SCROLLBACK_MAX_LINES)")
        }
    }

    /// The byte limit as the library reports it, or nil when unlimited.
    func scrollbackMaxBytes() throws -> Int? {
        try perform { t in
            var value = 0
            return try vtValue(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SCROLLBACK_MAX_BYTES, &value),
                               "terminal_get(SCROLLBACK_MAX_BYTES)") ? value : nil
        }
    }

    func scrollbackRows() throws -> Int {
        try perform { t in
            var value = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &value),
                   "terminal_get(SCROLLBACK_ROWS)")
            return value
        }
    }

    func scrollViewport(_ behavior: GhosttyTerminalScrollViewport) throws {
        try perform { t in
            viewportRevision &+= 1
            try vt(ghostty_terminal_scroll_viewport(t, behavior), "terminal_scroll_viewport")
            compression.wake()
        }
    }

    func memory() throws -> MemoryReport {
        let usage = try memoryUsage()
        return MemoryReport(
            residentBytes: UInt64(usage.primary_resident_bytes) + UInt64(usage.alternate_resident_bytes),
            virtualBytes: UInt64(usage.primary_virtual_bytes) + UInt64(usage.alternate_virtual_bytes),
            imageBytes: UInt64(usage.primary_image_bytes) + UInt64(usage.alternate_image_bytes),
            compressionSupported: usage.compression_supported,
            compressedPages: usage.primary_compressed_pages + usage.alternate_compressed_pages)
    }

    /// The pages of the main screen with its scrollback.
    func pages() throws -> Int { Int(try memoryUsage().primary_pages) }

    private func memoryUsage() throws -> GhosttyTerminalMemoryUsage {
        try perform { t in
            var usage = GhosttyTerminalMemoryUsage()
            usage.size = MemoryLayout<GhosttyTerminalMemoryUsage>.size
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MEMORY_USAGE, &usage),
                   "terminal_get(MEMORY_USAGE)")
            return usage
        }
    }

    // MARK: State

    func mode(_ mode: GhosttyMode) throws -> Bool {
        try perform { t in
            var config = GhosttyTerminalModeConfig()
            config.mode = mode
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MODE, &config), "terminal_get(MODE)")
            return config.value
        }
    }

    func setMode(_ mode: GhosttyMode, _ value: Bool) throws {
        try perform { t in
            var config = GhosttyTerminalModeConfig()
            config.mode = mode
            config.value = value
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_MODE, &config), "terminal_set(MODE)")
        }
    }

    func string(_ data: GhosttyTerminalData, _ call: String) throws -> String {
        try perform { t in
            var s = GhosttyString()
            return try vtValue(ghostty_terminal_get(t, data, &s), call) ? copyString(s) : ""
        }
    }

    /// Nil when the terminal has no value for `data`.
    func flag(_ data: GhosttyTerminalData) throws -> Bool? {
        try perform { t in
            var value = false
            return try vtValue(ghostty_terminal_get(t, data, &value), "terminal_get(\(data.rawValue))") ? value : nil
        }
    }

    /// As if the program had reported it, but without the callback.
    func setWorkingDirectory(_ path: String) throws {
        try perform { t in
            try Array(path.utf8).withUnsafeBufferPointer { bytes in
                var path = GhosttyString(ptr: bytes.baseAddress, len: bytes.count)
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_PWD, &path), "terminal_set(PWD)")
            }
        }
    }

    func onAlternateScreen() throws -> Bool {
        try perform { t in
            var screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen), "terminal_get(ACTIVE_SCREEN)")
            return screen != GHOSTTY_TERMINAL_SCREEN_PRIMARY
        }
    }

    /// Nil when the terminal has no such color.
    func color(_ data: GhosttyTerminalData) throws -> GhosttyColorRgb? {
        try perform { t in
            var color = GhosttyColorRgb()
            return try vtValue(ghostty_terminal_get(t, data, &color), "terminal_get(\(data.rawValue))") ? color : nil
        }
    }

    /// The W3C cursor name the program selected with OSC 22.
    func pointerShape() throws -> String {
        try perform { t in
            var shape = GHOSTTY_MOUSE_SHAPE_TEXT
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MOUSE_SHAPE, &shape), "terminal_get(MOUSE_SHAPE)")
            let name = Int(shape.rawValue)
            return Self.pointerShapes.indices.contains(name) ? Self.pointerShapes[name] : "default"
        }
    }

    /// In the order of `GhosttyMouseShape`.
    private static let pointerShapes = [
        "default", "context-menu", "help", "pointer", "progress", "wait", "cell", "crosshair", "text", "vertical-text",
        "alias", "copy", "move", "no-drop", "not-allowed", "grab", "grabbing", "all-scroll", "col-resize", "row-resize",
        "n-resize", "e-resize", "s-resize", "w-resize", "ne-resize", "nw-resize", "se-resize", "sw-resize", "ew-resize",
        "ns-resize", "nesw-resize", "nwse-resize", "zoom-in", "zoom-out",
    ]

    func scrollbar() throws -> GhosttyTerminalScrollbar {
        try perform { t in
            var bar = GhosttyTerminalScrollbar()
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &bar), "terminal_get(SCROLLBAR)")
            return bar
        }
    }

    /// Plain text of the screen, or of a selection, through the formatter
    /// (guide-selection: Copying it out). The formatter borrows the terminal,
    /// so it lives and dies inside this queue call.
    func text(selection: GhosttySelection? = nil, unwrap: Bool = false, trim: Bool = true,
              emit: GhosttyFormatterFormat = GHOSTTY_FORMATTER_FORMAT_PLAIN, extras: GhosttyFormatterExtras = 0) throws -> String {
        try perform { t in
            var formatter: GhosttyFormatter?
            try vt(ghostty_formatter_terminal_new(nil, &formatter, t), "formatter_terminal_new")
            defer { ghostty_formatter_free(formatter) }
            var emit = emit
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EMIT, &emit), "formatter_set(EMIT)")
            var trim = trim
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_TRIM, &trim), "formatter_set(TRIM)")
            var extras = extras
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EXTRAS, &extras), "formatter_set(EXTRAS)")
            var unwrapValue = unwrap
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_UNWRAP, &unwrapValue),
                   "formatter_set(UNWRAP)")
            if var sel = selection {
                try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &sel),
                       "formatter_set(SELECTION)")
            }
            var buf: UnsafeMutablePointer<UInt8>?
            var len = 0
            try vt(ghostty_formatter_format_alloc(formatter, nil, &buf, &len), "formatter_format_alloc")
            defer { ghostty_free(nil, buf, len) }
            guard let buf, len > 0 else { return "" }
            return String(decoding: UnsafeBufferPointer(start: buf, count: len), as: UTF8.self)
        }
    }

    /// Counted from the oldest row.
    func screenPoint(of ref: GhosttyGridRef) throws -> GhosttyPointCoordinate {
        try perform { t in
            var ref = ref, point = GhosttyPointCoordinate()
            try vt(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_SCREEN, &point),
                   "terminal_point_from_grid_ref")
            return point
        }
    }

    /// A viewport cell as a grid reference, valid until the next change.
    func gridRef(x: UInt16, y: UInt32, tag: GhosttyPointTag = GHOSTTY_POINT_TAG_VIEWPORT) throws -> GhosttyGridRef {
        try perform { t in
            var ref = GhosttyGridRef()
            var point = GhosttyPoint()
            point.tag = tag
            point.value.coordinate = GhosttyPointCoordinate(x: x, y: y)
            try vt(ghostty_terminal_grid_ref(t, point, &ref), "terminal_grid_ref")
            return ref
        }
    }

    /// The installed selection's text, as the clipboard would get it.
    func selectionText() throws -> String? {
        try perform { _ in try selection().map { try text(selection: $0, unwrap: true) } }
    }

    /// The installed selection; its references are valid until the next change.
    func selection() throws -> GhosttySelection? {
        try perform { t in
            var selection = GhosttySelection()
            return try vtValue(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SELECTION, &selection),
                               "terminal_get(SELECTION)") ? selection : nil
        }
    }

    func setSelection(_ selection: GhosttySelection?) throws {
        try perform { t in
            let changed = try selectionDiffers(from: selection)
            defer { if changed { selectionChanged?() } }
            if var sel = selection {
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SELECTION, &sel), "terminal_set(SELECTION)")
            } else {
                try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SELECTION, nil), "terminal_set(SELECTION)")
            }
        }
    }

    private func selectionDiffers(from selection: GhosttySelection?) throws -> Bool {
        try perform { t in
            guard var old = try self.selection(), var new = selection else { return try self.selection() != nil || selection != nil }
            var equal = false
            try vt(ghostty_terminal_selection_equal(t, &old, &new, &equal), "terminal_selection_equal")
            return !equal
        }
    }
}
