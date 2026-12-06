// The steps of the headless script, each with its expectation.
import Foundation
import GhosttyVt

private func hex(_ bytes: [UInt8]) -> String { bytes.map { String(format: "%02x", $0) }.joined() }

extension Headless {
    func stepStart() throws {
        let ok = pumpUntil(timeout: 10) { pane.tail.contains("pane$ ") }
        expect("shell-prompt", ok, "prompt seen before the first command")
    }

    /// Every effect the probe triggers, answered by the host callbacks.
    func stepEffects() throws {
        try run(". ~/probe.zsh", timeout: 20)
        let seen = Set(pane.effects.map(\.effect))
        for name in ["reset", "pwd_changed", "progress_report", "desktop_notification", "clipboard_write",
                     "clipboard_read", "unknown_sequence", "resize_window", "semantic_prompt", "render_hold",
                     "write_pty", "device_attributes", "xtversion", "size", "color_scheme", "enquiry"] {
            expect("effect-\(name)", seen.contains(name), "callback received")
        }
        // The shell prints every reply it read on one (wrapped) line.
        let start = pane.tail.range(of: "cpr=")
        let end = pane.tail.range(of: "__done_")
        var replies = ""
        if let start, let end, start.lowerBound < end.lowerBound {
            replies = String(pane.tail[start.lowerBound..<end.lowerBound]).replacingOccurrences(of: "\r\n", with: "")
        }
        measurements["probe_replies"] = replies
        expect("replies-read-by-shell", replies.contains("cpr=^[[") && replies.contains("da=^[[?62;") &&
            replies.contains("xv=^[P>|pane 0") && replies.contains("enq=pane-enq"), replies)
    }

    func stepTitle() throws {
        try run(#"printf '\033]0;pane-title\007\a'; echo hello-pane"#)
        expect("title", pane.title() == "pane-title", pane.title())
        expect("effect-bell", pane.effects.contains { $0.effect == "bell" }, "BEL after the title")
        let f = try frame("frame-1-prompt")
        expect("frame-1-text", f.lines.contains("hello-pane"), "render state row text holds the output")
    }

    /// 10,000 lines through the PTY; the rate is from Enter to the marker.
    func stepThroughput() throws {
        let before = pane.bytesFromPTY
        let start = Date()
        let ok = try run("seq 1 10000", timeout: 120)
        let seconds = Date().timeIntervalSince(start)
        measurements["print_10000_seconds"] = seconds
        measurements["print_10000_lines_per_second"] = Int(10000 / seconds)
        measurements["print_10000_pty_bytes"] = pane.bytesFromPTY - before
        expect("print-10000", ok, "marker after seq 1 10000")
        var scrollback = 0
        var total = 0
        _ = ghostty_terminal_get(pane.terminal, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &scrollback)
        _ = ghostty_terminal_get(pane.terminal, GHOSTTY_TERMINAL_DATA_TOTAL_ROWS, &total)
        measurements["scrollback_rows"] = scrollback
        measurements["total_rows"] = total
        expect("scrollback-kept", total > 10000, "total rows \(total), scrollback rows \(scrollback)")
    }

    func stepScroll() throws {
        let bottom = pane.scrollbar()
        pane.scroll(delta: -5000)
        let up = pane.scrollbar()
        let f = try frame("frame-2-scrollback")
        let first = Int(f.lines.first ?? "") ?? -1
        expect("scroll-viewport", up.offset + 5000 == bottom.offset && first > 0 && first < 10000,
               "offset \(bottom.offset) -> \(up.offset), first row \(first)")
        pane.scrollToBottom()
        expect("scroll-bottom", pane.scrollbar().offset == bottom.offset, "back to the active area")
    }

    func stepResize() throws {
        try pane.resize(cols: 100, rows: 30)
        try run("stty size")
        expect("resize-pty", pane.tail.contains("30 100"), "stty size after resize")
        var cols: UInt16 = 0
        _ = ghostty_terminal_get(pane.terminal, GHOSTTY_TERMINAL_DATA_COLS, &cols)
        expect("resize-terminal", cols == 100, "terminal cols \(cols)")
    }

    func stepSelectionAndSearch() throws {
        try run("echo alpha bravo charlie")
        let lines = try frame("frame-scratch").lines
        frames.removeLast()
        guard let row = lines.lastIndex(of: "alpha bravo charlie") else {
            expect("selection-row", false, "output row not found")
            return
        }
        let word = try selectWord(pane, x: 7, y: UInt32(row))
        let wordText = try formatText(pane, selection: word)
        expect("select-word", wordText == "bravo", wordText)
        let range = try selectRange(pane, from: (0, UInt32(row)), to: (18, UInt32(row)))
        let rangeText = try formatText(pane, selection: range)
        expect("select-range", rangeText == "alpha bravo charlie", rangeText)
        let installed = try installSelection(pane, word)
        let installedText = try installed.map { try formatText(pane, selection: $0) } ?? ""
        expect("terminal-selection", installedText == "bravo", installedText)
        measurements["selection"] = ["word": wordText, "range": rangeText, "installed": installedText]

        let charlie = try runSearch(pane, needle: "charlie")
        let nines = try runSearch(pane, needle: "9999")
        expect("search-visible", charlie.total == 2 && charlie.selectedText == "charlie",
               "charlie total \(charlie.total) selected \(charlie.selectedText)")
        expect("search-scrollback", nines.total == 1 && nines.selectedText == "9999",
               "9999 total \(nines.total) selected \(nines.selectedText)")
        measurements["search"] = [
            ["needle": charlie.needle, "total": charlie.total, "selected": charlie.selectedText,
             "viewport_matches": charlie.viewport.map { [$0.row, $0.startX, $0.endX] }],
            ["needle": nines.needle, "total": nines.total, "selected": nines.selectedText,
             "viewport_matches": nines.viewport.map { [$0.row, $0.startX, $0.endX] }],
        ]
        let f = try frame("frame-3-select-search", highlights: charlie.viewport)
        expect("frame-3-selection", f.selectedRows == 1, "rows with a selection range \(f.selectedRows)")
    }

    /// Encoded bytes for keys the shell never receives, and mouse and focus
    /// encoding after the program turns those modes on.
    func stepEncoders() throws {
        let ctrlC = try keys.encode(pane, key: GHOSTTY_KEY_C, mods: modCtrl, unshifted: "c", text: "c")
        let up = try keys.encode(pane, key: GHOSTTY_KEY_ARROW_UP, mods: 0, unshifted: nil, text: "")
        try run(#"printf '\033[?1h\033[?1000h\033[?1006h\033[?1004h'"#)
        let upApp = try keys.encode(pane, key: GHOSTTY_KEY_ARROW_UP, mods: 0, unshifted: nil, text: "")
        let x = Float(2 * Int(pane.cellWidth) + 1)
        let y = Float(3 * Int(pane.cellHeight) + 1)
        let mouse = try encodeMousePress(pane, x: x, y: y)
        let focus = try encodeFocusGained(pane)
        try run(#"printf '\033[?1l\033[?1000l\033[?1006l\033[?1004l'"#)
        let samples = ["ctrl_c": hex(ctrlC), "arrow_up": hex(up), "arrow_up_app": hex(upApp),
                       "mouse_left_press_cell_2_3": hex(mouse), "focus_gained": hex(focus)]
        measurements["encoded"] = samples
        expect("encode-ctrl-c", hex(ctrlC) == "03", hex(ctrlC))
        expect("encode-arrow-modes", hex(up) == "1b5b41" && hex(upApp) == "1b4f41", "\(hex(up)) \(hex(upApp))")
        expect("encode-mouse-sgr", hex(mouse) == hex(Array("\u{1b}[<0;3;4M".utf8)), hex(mouse))
        expect("encode-focus", hex(focus) == "1b5b49", hex(focus))
    }

    /// Paste a command at the zsh prompt, which has bracketed paste on, then
    /// press Enter through the key encoder.
    func stepPaste() throws {
        let before = pane.effects.count
        let result = paste(pane, text: "echo pasted-text")
        let written = pane.effects[before...].filter { $0.effect == "write_pty" }.map(\.detail).joined()
        expect("paste-result", result == GHOSTTY_SUCCESS, "result \(result.rawValue)")
        expect("paste-bracketed", written.hasPrefix("1b5b3230307e") && written.hasSuffix("1b5b3230317e"), written)
        pane.clearTail()
        let enter = try keys.encode(pane, key: GHOSTTY_KEY_ENTER, mods: 0, unshifted: nil, text: "")
        enter.withUnsafeBytes { pane.writePTY($0) }
        let ran = pumpUntil(timeout: 5) { pane.tail.contains("\r\npasted-text\r\n") }
        expect("paste-ran", ran, "the shell ran the pasted command")
        let unsafeText = "echo a\necho b"
        expect("paste-unsafe-detected", !ghostty_paste_is_safe(unsafeText, unsafeText.utf8.count),
               "a newline outside a bracketed paste is unsafe")
    }

    /// A library behavior the pane hit, reproduced on a terminal with no PTY
    /// and no callbacks: after a full reset (ESC c) and OSC 133;A, growing the
    /// terminal loses a scrollback match that was there before the resize.
    func stepFindings() throws {
        var results: [String: Any] = [:]
        for (name, prefix) in [("osc133-only", "\u{1b}]133;A\u{07}"), ("reset-then-osc133", "\u{1b}c\u{1b}]133;A\u{07}")] {
            let t = try Pane(cols: 80, rows: 24, cellWidth: pane.cellWidth, cellHeight: pane.cellHeight)
            var text = prefix
            for i in 1...10000 { text += "\(i)\r\n" }
            text += "pane$ "
            let bytes = Array(text.utf8)
            bytes.withUnsafeBufferPointer { ghostty_terminal_vt_write(t.terminal, $0.baseAddress, $0.count) }
            let before = try runSearch(t, needle: "9999").total
            try check(ghostty_terminal_resize(t.terminal, 100, 30, t.cellWidth, t.cellHeight), "resize")
            let after = try runSearch(t, needle: "9999").total
            results[name] = ["matches_before_resize": before, "matches_after_resize": after]
        }
        measurements["finding_reset_osc133_resize"] = results
    }

    func stepExit() -> Int32 {
        try? keys.type("exit", into: pane)
        pumpUntil(timeout: 5) { false }
        return pane.stop()
    }
}
