import CoreText
import Foundation
import GhosttyVt

/// Each comment names the engine function that the answer must match.
extension HostPane {
    /// src/Surface.zig needsConfirmQuit
    public var needsConfirmQuit: Bool {
        if pane?.readOnly == true { return true }
        guard hasStarted, !processExited else { return false }
        return switch settings.resolved(scheme).values.confirmCloseSurface {
        case .always: true
        case .false: false
        case .true: read { try !$0.cursorIsAtPrompt() } ?? true
        }
    }

    /// The path of the child's terminal. login(1) runs as root, so `proc_pidinfo` refuses it and `sysctl` does not.
    public var ttyName: String? {
        guard let pid = pane?.childPID, pid > 0 else { return nil }
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var query = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&query, UInt32(query.count), &info, &size, nil, 0) == 0, size > 0,
              let name = devname(info.kp_eproc.e_tdev, S_IFCHR) else { return nil }
        return "/dev/" + String(cString: name)
    }

    public var selection: HostSelection? {
        read { core in try core.installedSelection().map { try describe($0, in: core) } }
    }

    /// Where the selection is in the whole text, in UTF-16 units. A rectangle gives the text from its first cell to its last.
    public var selectedTextRange: NSRange? {
        read { core in
            try core.installedSelection().map { selection in
                var range = try core.ordered(selection)
                range.rectangle = false
                let length = try core.untrimmedText(range).utf16.count
                range.start = try core.gridRef(x: 0, y: 0, tag: GHOSTTY_POINT_TAG_SCREEN)
                return NSRange(location: try core.untrimmedText(range).utf16.count - length, length: length)
            }
        }
    }

    /// The word under the pointer, for Quick Look.
    public var wordAtPointer: (text: String, origin: CGPoint)? { word(at: pointer) }

    /// The word at a view point, clamped to the grid (src/apprt/embedded.zig yen_surface_quicklook_word).
    func word(at point: CGPoint) -> (text: String, origin: CGPoint)? {
        guard let view = content?.projection, let pixels = try? view.selectionPoint(point) else { return nil }
        func cell(_ pixel: CGFloat, size: UInt32, count: UInt16) -> UInt16 {
            UInt16(min(max(0, pixel) / CGFloat(size), CGFloat(count - 1)))
        }
        let x = cell(pixels.x, size: view.grid.cellWidth, count: view.grid.cols)
        let y = cell(pixels.y, size: view.grid.cellHeight, count: view.grid.rows)
        let boundaries = pane?.inputSettings.wordBoundaries
        return read { core in
            guard let range = try core.word(at: core.gridRef(x: x, y: UInt32(y)), boundaries: boundaries) else { return nil }
            let word = try describe(range, in: core)
            return word.text.isEmpty ? nil : (word.text, word.origin)
        }
    }

    /// The regular face at its size in points. The renderer's copy is in pixels.
    public var textFont: CTFont? {
        guard let face = content?.physical?.font else { return nil }
        return CTFontCreateCopyWithAttributes(face.font, CTFontGetSize(face.font) / CGFloat(face.displayScale), nil, nil)
    }

    public func text(visibleOnly: Bool) -> String {
        read { core in
            let tag = visibleOnly ? GHOSTTY_POINT_TAG_VIEWPORT : GHOSTTY_POINT_TAG_SCREEN
            // The screen and the active area end at the same cell.
            let last = visibleOnly ? GHOSTTY_POINT_TAG_VIEWPORT : GHOSTTY_POINT_TAG_ACTIVE
            let grid = core.geometry
            var range = GhosttySelection()
            range.start = try core.gridRef(x: 0, y: 0, tag: tag)
            range.end = try core.gridRef(x: grid.cols - 1, y: UInt32(grid.rows) - 1, tag: last)
            return try core.untrimmedText(range)
        } ?? ""
    }

    /// The input method's place, not the cell: the middle of the cursor cell and its bottom edge in view points,
    /// with the cell's height and the marked text's width. The engine leaves that width in pixels and keeps the
    /// place while the pane is scrolled back (src/Surface.zig imePoint).
    public var cursorRect: CGRect? {
        guard let content, let view = content.projection, let pane,
              let (cursor, text) = read({ (try $0.cursor(), pane.markedText) }) else { return nil }
        let scale = CGFloat(view.scale)
        let cell = CGSize(width: CGFloat(view.grid.cellWidth), height: CGFloat(view.grid.cellHeight))
        let marked = (text ?? "").reduce(0) { $0 + cellWidth(of: $1) }
        let free = CGFloat(Int(view.grid.cols) - Int(cursor.x) - 1) * cell.width + (view.padding.width * scale).rounded(.down)
        return CGRect(x: view.layerFrame.minX + (CGFloat(cursor.x) + 0.5) * cell.width / scale,
                      y: view.layerFrame.minY + CGFloat(cursor.y + 1) * cell.height / scale,
                      width: min(CGFloat(marked) * cell.width, free), height: cell.height / scale)
    }

    private func read<T>(_ body: (TerminalCore) throws -> T?) -> T? {
        guard let core = pane?.core else { return nil }
        var value: T?
        attempt { value = try core.perform { _ in try body(core) } }
        return value
    }

    /// Text and place of a range (src/Surface.zig dumpTextLocked).
    private func describe(_ range: GhosttySelection, in core: TerminalCore) throws -> HostSelection {
        let text = try core.untrimmedText(range)
        guard let content, let view = content.projection, let face = content.physical?.font,
              let (start, end) = try core.viewportCells(of: range) else {
            return HostSelection(text: text, offset: 0, length: 0, origin: CGPoint(x: -1, y: -1))
        }
        let scale = CGFloat(view.scale)
        let columns = Int(view.grid.cols), offset = start.y * columns + start.x
        let baseline = (start.y + 1) * Int(view.grid.cellHeight) - face.baseline
        return HostSelection(text: text, offset: offset, length: end.y * columns + end.x - offset,
                             origin: CGPoint(x: view.layerFrame.minX + CGFloat(start.x * Int(view.grid.cellWidth)) / scale,
                                             y: view.layerFrame.minY + CGFloat(baseline) / scale))
    }
}

/// Selections and references stay valid only inside one `perform`.
extension TerminalCore {
    fileprivate func cursorIsAtPrompt() throws -> Bool {
        try perform { t in
            var atPrompt = false
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT, &atPrompt),
                   "terminal_get(CURSOR_AT_PROMPT)")
            return atPrompt
        }
    }

    fileprivate func cursor() throws -> (x: UInt16, y: Int) {
        try perform { t in
            var x: UInt16 = 0, y: UInt16 = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_X, &x), "terminal_get(CURSOR_X)")
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &y), "terminal_get(CURSOR_Y)")
            return (x, Int(y))
        }
    }

    fileprivate func installedSelection() throws -> GhosttySelection? {
        try perform { t in
            var range = GhosttySelection()
            return try vtValue(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SELECTION, &range),
                               "terminal_get(SELECTION)") ? range : nil
        }
    }

    /// Nil boundaries are the library's own.
    fileprivate func word(at cell: GhosttyGridRef, boundaries: [UInt32]?) throws -> GhosttySelection? {
        try perform { t in
            var options = GhosttyTerminalSelectWordOptions()
            options.size = MemoryLayout<GhosttyTerminalSelectWordOptions>.size
            options.ref = cell
            return try (boundaries ?? []).withUnsafeBufferPointer { codepoints in
                if boundaries != nil {
                    options.boundary_codepoints = codepoints.baseAddress
                    options.boundary_codepoints_len = codepoints.count
                }
                var range = GhosttySelection()
                return try vtValue(ghostty_terminal_select_word(t, &options, &range), "terminal_select_word") ? range : nil
            }
        }
    }

    /// Accessibility and Quick Look keep written spaces; the clipboard text is trimmed.
    fileprivate func untrimmedText(_ range: GhosttySelection) throws -> String {
        try perform { t in
            var formatter: GhosttyFormatter?
            try vt(ghostty_formatter_terminal_new(nil, &formatter, t), "formatter_terminal_new")
            defer { ghostty_formatter_free(formatter) }
            var emit = GHOSTTY_FORMATTER_FORMAT_PLAIN, trim = false, unwrap = true, range = range
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_EMIT, &emit), "formatter_set(EMIT)")
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_TRIM, &trim), "formatter_set(TRIM)")
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_UNWRAP, &unwrap), "formatter_set(UNWRAP)")
            try vt(ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &range), "formatter_set(SELECTION)")
            var bytes: UnsafeMutablePointer<UInt8>?
            var count = 0
            try vt(ghostty_formatter_format_alloc(formatter, nil, &bytes, &count), "formatter_format_alloc")
            defer { ghostty_free(nil, bytes, count) }
            return String(decoding: UnsafeBufferPointer(start: bytes, count: count), as: UTF8.self)
        }
    }

    fileprivate func ordered(_ range: GhosttySelection) throws -> GhosttySelection {
        try perform { t in
            var range = range, ordered = GhosttySelection()
            try vt(ghostty_terminal_selection_ordered(t, &range, GHOSTTY_SELECTION_ORDER_FORWARD, &ordered),
                   "terminal_selection_ordered")
            return ordered
        }
    }

    /// The first and last cell in viewport coordinates, or nil when no part is visible. The first cell is
    /// clamped to the viewport. The last one is not, because the engine counts cells below the viewport too.
    fileprivate func viewportCells(of range: GhosttySelection) throws -> (start: (x: Int, y: Int), end: (x: Int, y: Int))? {
        try perform { t in
            let ordered = try ordered(range)
            func screenCell(_ ref: GhosttyGridRef) throws -> (x: Int, y: Int) {
                var ref = ref, point = GhosttyPointCoordinate()
                try vt(ghostty_terminal_point_from_grid_ref(t, &ref, GHOSTTY_POINT_TAG_SCREEN, &point),
                       "terminal_point_from_grid_ref")
                return (Int(point.x), Int(point.y))
            }
            let top = try screenCell(gridRef(x: 0, y: 0)).y
            var start = try screenCell(ordered.start), end = try screenCell(ordered.end)
            start.y -= top
            end.y -= top
            guard end.y >= 0, start.y < Int(geometry.rows) else { return nil }
            return (start.y < 0 ? (0, 0) : start, end)
        }
    }
}

/// Cells a marked-text character covers: two for East Asian wide and emoji
/// ranges, else one. The terminal decides widths for real output; marked
/// text never reaches it, so the drawer estimates.
func cellWidth(of character: Character) -> Int {
    let wide: [ClosedRange<UInt32>] = [0x1100...0x115F, 0x2E80...0xA4CF, 0xAC00...0xD7A3, 0xF900...0xFAFF,
                                        0xFE30...0xFE4F, 0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x1F300...0x1FAFF,
                                        0x20000...0x3FFFD]
    return character.unicodeScalars.contains { s in wide.contains { $0.contains(s.value) } } ? 2 : 1
}
