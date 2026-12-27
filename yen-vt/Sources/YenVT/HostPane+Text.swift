import CoreText
import GhosttyVt

/// Each comment names the engine function that the answer must match.
extension HostPane {
    public var needsConfirmQuit: Bool { pane != nil && !processExited }

    public var ttyName: String? { nil }

    public var selection: HostSelection? { nil }

    /// The word under the pointer, for Quick Look.
    public var wordAtPointer: (text: String, origin: CGPoint)? { nil }

    /// The regular face at its size in points.
    public var textFont: CTFont? { content?.physical?.font.font }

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

    /// The cursor cell in view points from the top left, for the input method's window.
    public var cursorRect: CGRect? {
        guard let content, let cursor = content.lastCursor else { return nil }
        return content.projection?.imeRect(column: cursor.x, row: cursor.y)
    }

    private func read<T>(_ body: (TerminalCore) throws -> T?) -> T? {
        guard let core = pane?.core else { return nil }
        var value: T?
        attempt { value = try core.perform { _ in try body(core) } }
        return value
    }
}

/// Selections and references stay valid only inside one `perform`.
extension TerminalCore {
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
}
