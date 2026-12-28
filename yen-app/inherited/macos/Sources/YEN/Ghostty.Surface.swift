import CoreText
import Foundation
import os
import YENKit

extension YEN {
    @MainActor
    protocol Surface: AnyObject {
        var foregroundPID: Int? { get }
        var ttyName: String? { get }
        var mouseCaptured: Bool { get }
        var needsConfirmQuit: Bool { get }
        var processExited: Bool { get }
        var hasSelection: Bool { get }
        var selectedRange: NSRange? { get }
        /// The place of the selection in the whole text, in UTF-16 units.
        var selectedTextRange: NSRange? { get }
        var selectionOrigin: CGPoint? { get }
        var selectedText: String? { get }
        var textFont: CTFont? { get }
        func wordAtCursor() -> (text: String, origin: CGPoint)?
        func contents(visibleOnly: Bool) -> String
        func inputMethodRect(cellSize: CGSize) -> CGRect
        func resize(width: UInt32, height: UInt32) -> TerminalGridSize
        func setDisplayID(_ id: UInt32)
        func setContentScale(x: Double, y: Double)
        func setFocused(_ focused: Bool)
        func setPreedit(_ text: String?)
        func sendPressure(stage: UInt32, pressure: Double)
        func sendText(_ text: String)
        func pasteText(_ text: String)
        func keyTranslationMods(_ mods: Input.Mods) -> Input.Mods
        /// Answers whether the pane used the key.
        @discardableResult func send(_ key: Input.RawKey) -> Bool
        /// The binding this key would run now, without running it.
        func binding(for key: Input.RawKey) -> Input.BindingFlags?
        @discardableResult func sendMouseButton(_ event: Input.MouseButtonEvent) -> Bool
        func sendMousePos(_ event: Input.MousePosEvent)
        func sendMouseScroll(_ event: Input.MouseScrollEvent)
        func send(_ command: TerminalCommand)
        func perform(action: String) -> Bool
        func setVisible(_ visible: Bool)
        func setDarkMode(_ dark: Bool)
        func apply(_ config: YEN.Config)
        func splitConfiguration() -> YEN.SurfaceConfiguration
    }

    @MainActor
    final class EngineSurface {
        /// Deinitialization and synchronous engine callbacks use the immutable handle.
        nonisolated(unsafe) private let surface: yen_surface_t

        /// Initialize from the C structure.
        init(cSurface: yen_surface_t) {
            self.surface = cSurface
        }

        deinit {
            guard !Thread.isMainThread else {
                // The surface remains registered with the app and holds unretained
                // userdata until it is freed. When already on the main thread, free
                // it synchronously so teardown completes before we disappear.
                yen_surface_free(surface)
                return
            }
            // deinit is not guaranteed to happen on the main actor and our API
            // calls into libyen must happen there so we capture the surface
            // value so we don't capture `self` and then we detach it in a task.
            // We can't wait for the task to succeed so this will happen sometime
            // but that's okay.
            nonisolated(unsafe) let surface = self.surface
            Task.detached { @MainActor in
                yen_surface_free(surface)
            }
        }

        /// Send text to the terminal using paste semantics. This doesn't send key events, so keyboard
        /// shortcuts and other encodings do not take effect. Bracketed paste framing is applied when
        /// the terminal has enabled it.
        func sendText(_ text: String) {
            let len = text.utf8CString.count
            if len == 0 { return }

            text.withCString { ptr in
                // len includes the null terminator so we do len - 1
                yen_surface_text(surface, ptr, UInt(len - 1))
            }
        }

        /// Paste text into the terminal as if it came from the clipboard. Unlike `sendText`, this
        /// honors paste protection, so unsafe text (e.g. containing newlines) prompts for
        /// confirmation first. Use this for text from external sources such as drag and drop.
        func pasteText(_ text: String) {
            let len = text.utf8CString.count
            if len <= 1 { return }

            text.withCString { ptr in
                // len includes the null terminator so we do len - 1
                yen_surface_paste_text(surface, ptr, UInt(len - 1))
            }
        }

        /// Returns the modifiers that participate in text translation for key
        /// events on this surface. This honors configuration such as
        /// `macos-option-as-alt`, which may exclude option from translation.
        ///
        /// - Parameter mods: The full set of modifiers for the key event.
        /// - Returns: The subset of `mods` to use for keyboard layout translation.
        func keyTranslationMods(_ mods: Input.Mods) -> Input.Mods {
            Input.Mods(cMods: yen_surface_key_translation_mods(surface, mods.cMods))
        }

        /// Send a key event, with keyboard shortcuts, key bindings and terminal encoding.
        /// Unlike `sendText`, this uses the complete key event.
        func send(_ key: Input.RawKey) -> Bool {
            key.withCValue { yen_surface_key(surface, $0) }
        }

        func binding(for key: Input.RawKey) -> Input.BindingFlags? {
            var flags = yen_binding_flags_e(0)
            guard key.withCValue({ yen_surface_key_is_binding(surface, $0, &flags) }) else { return nil }
            return Input.BindingFlags(cFlags: flags)
        }

        /// Whether the terminal has captured mouse input.
        ///
        /// When the mouse is captured, the terminal application is receiving mouse events
        /// directly rather than the host system handling them. This typically occurs when
        /// a terminal application enables mouse reporting mode.
        var mouseCaptured: Bool {
            yen_surface_mouse_captured(surface)
        }

        /// The PID of the foreground process group attached to the PTY.
        var foregroundPID: Int? {
            let pid = yen_surface_foreground_pid(surface)
            guard pid != 0 else { return nil }
            return Int(exactly: pid)
        }

        /// The PTY device name for this surface.
        var ttyName: String? {
            let ttyName = AllocatedString(yen_surface_tty_name(surface)).string
            return ttyName.isEmpty ? nil : ttyName
        }

        /// Send a mouse button event to the terminal.
        ///
        /// This sends a complete mouse button event including the button state (press/release),
        /// which button was pressed, and any modifier keys that were held during the event.
        /// The terminal processes this event according to its mouse handling configuration.
        ///
        /// - Parameter event: The mouse button event to send to the terminal
        @discardableResult func sendMouseButton(_ event: Input.MouseButtonEvent) -> Bool {
            yen_surface_mouse_button(
                surface,
                event.action.cMouseState,
                event.button.cMouseButton,
                event.mods.cMods)
        }

        /// Send a mouse position event to the terminal.
        ///
        /// This reports the current mouse position to the terminal, which may be used
        /// for mouse tracking, hover effects, or other position-dependent features.
        /// The terminal will only receive these events if mouse reporting is enabled.
        ///
        /// - Parameter event: The mouse position event to send to the terminal
        func sendMousePos(_ event: Input.MousePosEvent) {
            yen_surface_mouse_pos(
                surface,
                event.x,
                event.y,
                event.mods.cMods)
        }

        /// Send a mouse scroll event to the terminal.
        ///
        /// This sends scroll wheel input to the terminal with delta values for both
        /// horizontal and vertical scrolling, along with precision and momentum information.
        /// The terminal processes this according to its scroll handling configuration.
        ///
        /// - Parameter event: The mouse scroll event to send to the terminal
        func sendMouseScroll(_ event: Input.MouseScrollEvent) {
            yen_surface_mouse_scroll(
                surface,
                event.x,
                event.y,
                event.mods.cScrollMods)
        }

        /// Perform a keybinding action.
        ///
        /// The action can be any valid keybind parameter. e.g. `keybind = goto_tab:4`
        /// you can perform `goto_tab:4` with this.
        ///
        /// Returns true if the action was performed. Invalid actions return false.
        func perform(action: String) -> Bool {
            let len = action.utf8CString.count
            if len == 0 { return false }
            return action.withCString { cString in
                yen_surface_binding_action(surface, cString, UInt(len - 1))
            }
        }
    }
}

extension YEN.Surface {
    func sendKeyEvent(_ event: YEN.Input.KeyEvent) { send(YEN.Input.RawKey(event)) }
}

enum TerminalCommand {
    enum Direction { case up, down, left, right }
    case newTab, newWindow, toggleFullscreen, toggleInspector, toggleSplitZoom
    case increaseFontSize(Int), decreaseFontSize(Int), resetFontSize, resetTerminal
    case split(Direction), focus(YEN.SplitFocusDirection), resize(YEN.SplitResizeDirection, UInt16)
    case equalize, requestClose
}

extension YEN.EngineSurface: YEN.Surface {
    func send(_ command: TerminalCommand) {
        let action: String
        switch command {
        case .newTab: action = "new_tab"
        case .newWindow: action = "new_window"
        case .toggleFullscreen: action = "toggle_fullscreen"
        case .toggleInspector: action = "inspector:toggle"
        case .toggleSplitZoom: action = "toggle_split_zoom"
        case .increaseFontSize(let amount): action = "increase_font_size:\(amount)"
        case .decreaseFontSize(let amount): action = "decrease_font_size:\(amount)"
        case .resetFontSize: action = "reset_font_size"
        case .resetTerminal: action = "reset"
        case .split(let direction):
            switch direction {
            case .up: yen_surface_split(surface, YEN_SPLIT_DIRECTION_UP)
            case .down: yen_surface_split(surface, YEN_SPLIT_DIRECTION_DOWN)
            case .left: yen_surface_split(surface, YEN_SPLIT_DIRECTION_LEFT)
            case .right: yen_surface_split(surface, YEN_SPLIT_DIRECTION_RIGHT)
            }
            return
        case .focus(let direction):
            yen_surface_split_focus(surface, direction.toNative())
            return
        case .resize(let direction, let amount):
            yen_surface_split_resize(surface, direction.toNative(), amount)
            return
        case .equalize:
            yen_surface_split_equalize(surface)
            return
        case .requestClose:
            yen_surface_request_close(surface)
            return
        }

        if !perform(action: action) {
            YEN.logger.warning("action failed action=\(action, privacy: .public)")
        }
    }

    func setVisible(_ visible: Bool) {
        yen_surface_set_occlusion(surface, visible)
    }

    func setDarkMode(_ dark: Bool) {
        yen_surface_set_color_scheme(surface, dark ? YEN_COLOR_SCHEME_DARK : YEN_COLOR_SCHEME_LIGHT)
    }

    func apply(_ config: YEN.Config) {
        guard let value = config.config else { return }
        #if DEBUG && YEN_VT_DEBUG
        owner?.applying(config) { yen_surface_update_config(surface, value) }
        #else
        yen_surface_update_config(surface, value)
        #endif
    }

    func splitConfiguration() -> YEN.SurfaceConfiguration {
        YEN.SurfaceConfiguration(from: yen_surface_inherited_config(surface, YEN_SURFACE_CONTEXT_SPLIT))
    }
}

extension YEN.EngineSurface {
    var needsConfirmQuit: Bool {
        yen_surface_needs_confirm_quit(surface)
    }

    nonisolated var owner: YEN.App? {
        guard let data = yen_app_userdata(yen_surface_app(surface)) else { return nil }
        return Unmanaged<YEN.App>.fromOpaque(data).takeUnretainedValue()
    }

    nonisolated func denyClipboardRequest(_ state: UnsafeMutableRawPointer) {
        yen_surface_deny_clipboard_request(surface, state)
    }

    nonisolated func completeClipboardRequest(
        contents: [YEN.ClipboardContent],
        available: [String],
        state: UnsafeMutableRawPointer,
        confirmed: Bool = false,
        remember: Bool = false
    ) {
        // Copy everything into C memory for the duration of the call.
        var cStrings: [UnsafeMutablePointer<CChar>] = []
        var cDatas: [UnsafeMutableRawPointer] = []
        defer {
            cStrings.forEach { free($0) }
            cDatas.forEach { $0.deallocate() }
        }

        var cContents: [yen_clipboard_content_s] = []
        for entry in contents {
            guard let mime = strdup(entry.mime) else { continue }
            cStrings.append(mime)
            let buf = UnsafeMutableRawPointer.allocate(
                byteCount: max(entry.data.count, 1),
                alignment: 1)
            cDatas.append(buf)
            entry.data.withUnsafeBytes { src in
                if let base = src.baseAddress {
                    buf.copyMemory(from: base, byteCount: src.count)
                }
            }
            cContents.append(yen_clipboard_content_s(
                mime: mime,
                data: buf.assumingMemoryBound(to: CChar.self),
                len: entry.data.count))
        }

        var cAvailable: [UnsafePointer<CChar>] = []
        for mime in available {
            guard let str = strdup(mime) else { continue }
            cStrings.append(str)
            cAvailable.append(UnsafePointer(str))
        }

        cContents.withUnsafeBufferPointer { contentsBuf in
            cAvailable.withUnsafeBufferPointer { availableBuf in
                var complete = yen_clipboard_complete_s(
                    contents: contentsBuf.baseAddress,
                    contents_len: contentsBuf.count,
                    available: availableBuf.baseAddress,
                    available_len: availableBuf.count,
                    confirmed: confirmed,
                    remember: remember)
                yen_surface_complete_clipboard_request(surface, &complete, state)
            }
        }
    }
}

struct TerminalGridSize {
    let columns: UInt16
    let rows: UInt16
}

extension YEN.EngineSurface {
    var processExited: Bool { yen_surface_process_exited(surface) }

    var inspector: YEN.Inspector? {
        guard let value = yen_surface_inspector(surface) else { return nil }
        return YEN.Inspector(cInspector: value)
    }

    func freeInspector() {
        yen_inspector_free(surface)
    }

    func setFocused(_ focused: Bool) {
        yen_surface_set_focus(surface, focused)
    }

    func setDisplayID(_ id: UInt32) {
        yen_surface_set_display_id(surface, id)
    }

    func setContentScale(x: Double, y: Double) {
        yen_surface_set_content_scale(surface, x, y)
    }

    func resize(width: UInt32, height: UInt32) -> TerminalGridSize {
        yen_surface_set_size(surface, width, height)
        let size = yen_surface_size(surface)
        return TerminalGridSize(columns: size.columns, rows: size.rows)
    }

    func setPreedit(_ text: String?) {
        guard let text else {
            yen_surface_preedit(surface, nil, 0)
            return
        }
        text.withCString { yen_surface_preedit(surface, $0, UInt(text.utf8.count)) }
    }

    func sendPressure(stage: UInt32, pressure: Double) {
        yen_surface_mouse_pressure(surface, stage, pressure)
    }

    var hasSelection: Bool { yen_surface_has_selection(surface) }

    private func withSelection<T>(_ read: (yen_text_s) -> T) -> T? {
        var text = yen_text_s()
        guard yen_surface_read_selection(surface, &text) else { return nil }
        defer { yen_surface_free_text(surface, &text) }
        return read(text)
    }

    var selectedRange: NSRange? {
        withSelection { NSRange(location: Int($0.offset_start), length: Int($0.offset_len)) }
    }

    var selectedTextRange: NSRange? {
        guard let (end, text) = withSelection({ (Int($0.offset_start) + Int($0.offset_len), String(cString: $0.text)) }),
              !text.isEmpty else { return nil }
        let grid = yen_surface_size(surface)
        let columns = Int(grid.columns)
        guard columns > 0 else { return nil }

        // The engine reports the inclusive last cell relative to the viewport. Read through that cell
        // from the start of scrollback to distinguish repeated selections on different rows.
        let selection = yen_selection_s(
            top_left: .init(tag: YEN_POINT_SCREEN, coord: YEN_POINT_COORD_TOP_LEFT, x: 0, y: 0),
            bottom_right: .init(tag: YEN_POINT_VIEWPORT, coord: YEN_POINT_COORD_EXACT,
                                x: UInt32(end % columns), y: UInt32(end / columns)),
            rectangle: false)
        var prefix = yen_text_s()
        if yen_surface_read_text(surface, selection, &prefix) {
            defer { yen_surface_free_text(surface, &prefix) }
            let through = String(cString: prefix.text)
            if through.utf8.suffix(text.utf8.count).elementsEqual(text.utf8) {
                return NSRange(location: through.utf16.count - text.utf16.count, length: text.utf16.count)
            }
        }
        // Offscreen selections may have clipped coordinates. Only use an unambiguous match.
        let content = contents(visibleOnly: false) as NSString
        let first = content.range(of: text, options: .literal)
        guard first.location != NSNotFound, first == content.range(of: text, options: [.literal, .backwards]) else { return nil }
        return first
    }

    var selectionOrigin: CGPoint? {
        withSelection { CGPoint(x: $0.tl_px_x, y: $0.tl_px_y) }
    }

    var selectedText: String? {
        withSelection { String(cString: $0.text) }
    }

    func inputMethodRect(cellSize: CGSize) -> CGRect {
        var x = 0.0, y = 0.0, width = Double(cellSize.width), height = Double(cellSize.height)
        yen_surface_ime_point(surface, &x, &y, &width, &height)
        return CGRect(x: x, y: y, width: width, height: height)
    }

    var textFont: CTFont? {
        guard let raw = yen_surface_quicklook_font(surface) else { return nil }
        return Unmanaged<CTFont>.fromOpaque(raw).takeRetainedValue()
    }

    func wordAtCursor() -> (text: String, origin: CGPoint)? {
        var text = yen_text_s()
        guard yen_surface_quicklook_word(surface, &text) else { return nil }
        defer { yen_surface_free_text(surface, &text) }
        guard text.text_len > 0 else { return nil }
        return (String(cString: text.text), CGPoint(x: text.tl_px_x, y: text.tl_px_y))
    }

    func contents(visibleOnly: Bool) -> String {
        let tag = visibleOnly ? YEN_POINT_VIEWPORT : YEN_POINT_SCREEN
        let selection = yen_selection_s(
            top_left: .init(tag: tag, coord: YEN_POINT_COORD_TOP_LEFT, x: 0, y: 0),
            bottom_right: .init(tag: tag, coord: YEN_POINT_COORD_BOTTOM_RIGHT, x: 0, y: 0),
            rectangle: false)
        var text = yen_text_s()
        guard yen_surface_read_text(surface, selection, &text) else { return "" }
        defer { yen_surface_free_text(surface, &text) }
        return String(cString: text.text)
    }
}
