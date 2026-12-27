// What a key binding or a menu does to one terminal (Surface.zig performBindingAction).
import GhosttyVt

extension Pane {
    /// Bytes a binding sends. They always show the newest rows again, whatever `scroll-to-bottom` says.
    func sendDirectly(_ bytes: [UInt8]) throws {
        try core.perform { _ in
            write(bytes)
            try followOutput()
        }
    }

    func reset() {
        core.perform { ghostty_terminal_reset($0) }
        display.request()
    }

    // MARK: Clear

    /// Remove the scrollback and the rows above the cursor, or at a prompt the whole screen, which the shell then
    /// draws again (termio/Termio.zig clearScreen). False on the alternate screen.
    func clearScreen() throws -> Bool {
        try core.perform { _ in
            guard try !core.onAlternateScreen() else { return false }
            // The library erases only through sequences, and those must not land inside a program's own.
            core.atGround { [weak self] in
                guard let self else { return }
                try? eraseScreen()
                display.request()
            }
            return true
        }
    }

    private func eraseScreen() throws {
        try core.perform { t in
            try core.setSelection(nil)
            if try core.flag(GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT) == true {
                core.write(Array("\u{1b}[2J\u{1b}[3J".utf8))
                return reply([0x0c])
            }
            var row: UInt16 = 0
            try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &row), "terminal_get(CURSOR_Y)")
            if row > 0 { try scrollOut(row) }
            // The rows above are in the scrollback now, which goes, and so does every image.
            core.write(Array("\u{1b}[3J\u{1b}_Ga=d,d=A,q=2\u{1b}\\".utf8))
        }
    }

    /// Scroll the rows above the cursor out without what the program set: its margins would keep some of them,
    /// its origin mode would move the cursor, and its color would fill the new rows.
    private func scrollOut(_ rows: UInt16) throws {
        let origin = ghostty_mode_new(6, false), relative = try core.mode(origin)
        try core.setMode(origin, false)
        // The cursor keeps its column, in the first row.
        let state = try core.programState().replacing(/\u{1b}\[\d+;(\d+)H/, maxReplacements: 1) { "\u{1b}[1;\($0.1)H" }
        core.write(Array("\u{1b}[r\u{1b}[0s\u{1b}[m\u{1b}[\(rows)S\(state)".utf8))
        try core.setMode(origin, relative)
    }

    // MARK: Scroll

    func scroll(by rows: Int) throws { try scroll(GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA, .init(delta: rows)) }
    /// Counted from the oldest row.
    func scroll(toRow row: Int) throws { try scroll(GHOSTTY_TERMINAL_SCROLL_VIEWPORT_ROW, .init(row: row)) }
    func jump(prompts: Int) throws { try scroll(GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA_PROMPT, .init(delta_prompt: prompts)) }

    private func scroll(_ tag: GhosttyTerminalScrollViewportTag, _ value: GhosttyTerminalScrollViewportValue) throws {
        try core.scrollViewport(GhosttyTerminalScrollViewport(tag: tag, value: value))
        display.request()
    }

    // MARK: Selection

    /// False without a selection.
    func scrollToSelection() throws -> Bool {
        try core.perform { t in
            guard var selection = try core.selection() else { return false }
            var ordered = GhosttySelection()
            try vt(ghostty_terminal_selection_ordered(t, &selection, GHOSTTY_SELECTION_ORDER_FORWARD, &ordered),
                   "terminal_selection_ordered")
            try scroll(toRow: core.screenRow(of: ordered.start))
            return true
        }
    }

    /// Answers whether the screen holds any text to select.
    func selectAll() throws -> Bool {
        try core.perform { t in
            var selection = GhosttySelection()
            guard try vtValue(ghostty_terminal_select_all(t, &selection), "terminal_select_all") else { return false }
            try core.setSelection(selection)
            display.request()
            return true
        }
    }

    /// Move the end of the selection and keep it in view. False without a selection.
    func adjustSelection(_ change: GhosttySelectionAdjust) throws -> Bool {
        try core.perform { t in
            guard var selection = try core.selection() else { return false }
            try vt(ghostty_terminal_selection_adjust(t, &selection, change), "terminal_selection_adjust")
            try core.setSelection(selection)
            let end = try core.screenRow(of: selection.end), top = Int(try core.scrollbar().offset)
            let last = Int(core.geometry.rows) - 1
            if end < top { try scroll(toRow: end) } else if end > top + last { try scroll(toRow: end - last) }
            display.request()
            return true
        }
    }

    // MARK: Copy and export

    enum CopyFormat: String { case plain, vt, html, mixed }
    enum ScreenPart: String { case screen, history, selection }

    /// The selection as the clipboard gets it, or nil without one (Surface.zig copySelectionToClipboards).
    func copySelection(_ format: CopyFormat) throws -> [ClipboardContent]? {
        try core.perform { _ in
            guard let selection = try core.selection() else { return nil }
            let trim = input.settings.trimsCopiedSpaces, codepoints = input.settings.copiedCodepoints
            func content(_ mime: String, _ emit: GhosttyFormatterFormat, screenColors: Bool = true) throws -> ClipboardContent {
                ClipboardContent(mime: mime, data: Array(try core.export(selection, as: emit, trim: trim,
                                                                        screenColors: screenColors, codepoints).utf8))
            }
            switch format {
            case .plain: return [try content("text/plain", GHOSTTY_FORMATTER_FORMAT_PLAIN)]
            case .vt: return [try content("text/plain", GHOSTTY_FORMATTER_FORMAT_VT)]
            case .html: return [try content("text/html", GHOSTTY_FORMATTER_FORMAT_HTML)]
            // Rich text without the screen's own colors, which look wrong around trimmed lines.
            case .mixed: return [try content("text/plain", GHOSTTY_FORMATTER_FORMAT_PLAIN),
                                 try content("text/html", GHOSTTY_FORMATTER_FORMAT_HTML, screenColors: false)]
            }
        }
    }

    /// A finished selection, or nil when `copy-on-select` is off.
    func copyOnSelect() throws -> [ClipboardContent]? {
        try core.perform { _ in input.settings.copyOnSelect == .none ? nil : try copySelection(.mixed) }
    }

    /// A part of the screen with every written space, or nil when it is empty.
    func export(_ part: ScreenPart, as format: CopyFormat) throws -> String? {
        try core.perform { _ in
            guard let range = try range(of: part) else { return nil }
            let emit = switch format {
            case .plain, .mixed: GHOSTTY_FORMATTER_FORMAT_PLAIN
            case .vt: GHOSTTY_FORMATTER_FORMAT_VT
            case .html: GHOSTTY_FORMATTER_FORMAT_HTML
            }
            return try core.export(range, as: emit, trim: false, screenColors: true)
        }
    }

    private func range(of part: ScreenPart) throws -> GhosttySelection? {
        if part == .selection { return try core.selection() }
        let right = core.geometry.cols - 1
        let start = try core.gridRef(x: 0, y: 0, tag: GHOSTTY_POINT_TAG_SCREEN)
        if part == .screen {
            let bottom = UInt32(core.geometry.rows) - 1
            return GhosttySelection(start: start, end: try core.gridRef(x: right, y: bottom, tag: GHOSTTY_POINT_TAG_ACTIVE),
                                    rectangle: false)
        }
        // The alternate screen has none.
        let rows = try core.scrollbackRows()
        guard rows > 0 else { return nil }
        return GhosttySelection(start: start, end: try core.gridRef(x: right, y: UInt32(rows) - 1, tag: GHOSTTY_POINT_TAG_SCREEN),
                                rectangle: false)
    }
}

private extension TerminalCore {
    /// The sequences that set the program's margins, cursor (with a pending wrap), style and link again.
    func programState() throws -> String {
        let first = try gridRef(x: 0, y: 0, tag: GHOSTTY_POINT_TAG_ACTIVE)
        func output(_ extras: GhosttyFormatterExtras) throws -> String.UTF8View {
            try text(selection: GhosttySelection(start: first, end: first, rectangle: false),
                     emit: GHOSTTY_FORMATTER_FORMAT_VT, extras: extras).utf8
        }
        // The formatter writes the modes and the text first, and needs the modes to place the wrap.
        let modes = GHOSTTY_FORMATTER_EXTRA_MODES
        let all = try output(modes | GHOSTTY_FORMATTER_EXTRA_SCROLLING_REGION | GHOSTTY_FORMATTER_EXTRA_CURSOR
            | GHOSTTY_FORMATTER_EXTRA_STYLE | GHOSTTY_FORMATTER_EXTRA_HYPERLINK)
        return String(decoding: all.dropFirst(try output(modes).count), as: UTF8.self)
    }

    /// Counted from the oldest row.
    func screenRow(of ref: GhosttyGridRef) throws -> Int {
        Int(try screenPoint(of: ref).y)
    }

    /// Text of a range with the colors written out. The library's formatter leaves the 256 colors as names
    /// and the screen's own two colors out, so both are put in here (terminal/formatter.zig, Options).
    func export(_ range: GhosttySelection, as emit: GhosttyFormatterFormat, trim: Bool, screenColors: Bool,
                _ codepoints: [InputSettings.CopiedCodepoints] = []) throws -> String {
        try perform { t in
            var text = codepoints.applied(to: try text(selection: range, unwrap: true, trim: trim, emit: emit), as: emit,
                                          trimmed: trim)
            guard emit != GHOSTTY_FORMATTER_FORMAT_PLAIN else { return text }
            let html = emit == GHOSTTY_FORMATTER_FORMAT_HTML
            var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(), count: 256)
            try palette.withUnsafeMutableBufferPointer {
                try vt(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE, $0.baseAddress), "terminal_get(COLOR_PALETTE)")
            }
            if html {
                text.replace(/: var\(--vt-palette-(\d+)\);/) { match in
                    let color = palette[Int(match.1) ?? 0]
                    return ": rgb(\(color.r), \(color.g), \(color.b));"
                }
            } else {
                text.replace(/\u{1b}\[(38|48|58);5;(\d+)m/) { match in
                    let color = palette[Int(match.2) ?? 0]
                    return "\u{1b}[\(match.1);2;\(color.r);\(color.g);\(color.b)m"
                }
            }
            guard screenColors else { return text }
            let fg = try color(GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND), bg = try color(GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND)
            guard html else {
                return (fg.map { "\u{1b}]10;rgb:\(hex($0, "/"))\u{1b}\\" } ?? "")
                    + (bg.map { "\u{1b}]11;rgb:\(hex($0, "/"))\u{1b}\\" } ?? "") + text
            }
            let style = "white-space: pre;"
            if let end = text.firstRange(of: style)?.upperBound {
                text.insert(contentsOf: (bg.map { "background-color: #\(hex($0));" } ?? "")
                    + (fg.map { "color: #\(hex($0));" } ?? ""), at: end)
            }
            return text
        }
    }

    private func color(_ data: GhosttyTerminalData) throws -> GhosttyColorRgb? {
        try perform { t in
            var color = GhosttyColorRgb()
            return try vtValue(ghostty_terminal_get(t, data, &color), "terminal_get(\(data.rawValue))") ? color : nil
        }
    }

    private func hex(_ color: GhosttyColorRgb, _ separator: String = "") -> String {
        [color.r, color.g, color.b].map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined(separator: separator)
    }
}
