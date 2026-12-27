import CoreGraphics
import Foundation
import GhosttyVt

/// Runs a configured action (src/Surface.zig performBindingAction). False means that nothing happened,
/// and then a `performable:` key goes to the program.
extension HostPane {
    typealias Action = BindingDeclaration.Action

    /// Run one configured action, such as `scroll_page_up` or `new_tab`.
    public func perform(action: String) -> Bool {
        guard let action = try? Action(Array(action.utf8)[...]) else { return false }
        return perform(action)
    }

    func perform(_ action: Action) -> Bool {
        defer { hideFinishedSequence() }
        if let work = Self.appActions[action.name] ?? appAction(action) {
            _ = delegate?.panePerform(work)
            return true
        }
        if let work = Self.windowActions[action.name] ?? windowAction(action) {
            return delegate?.panePerform(work) == true
        }
        return performPaneAction(action)
    }

    /// The app does its own work once, and a pane's work happens in each pane (src/App.zig performAllAction).
    func performEverywhere(_ action: Action) {
        let once = Self.appActions[action.name] != nil || appAction(action) != nil
        if once || ["ignore", "undo", "redo", "show_gtk_inspector"].contains(action.name) {
            _ = perform(action)
        } else {
            _ = delegate?.panePerform(.everyPane(String(decoding: action.raw, as: UTF8.self)))
        }
    }

    /// The font's present size in points, which a new pane can inherit.
    public var fontSize: CGFloat? { content?.points ?? content?.physical?.points }

    // MARK: Work for the app

    /// The engine counts these as done whatever the app answers.
    private static let appActions: [String: HostAction] = [
        "new_window": .newWindow, "close_all_windows": .closeAllWindows,
        "toggle_quick_terminal": .toggleQuickTerminal, "toggle_visibility": .toggleVisibility,
        "check_for_updates": .checkForUpdates, "reload_config": .reloadConfig, "open_config": .openConfig, "quit": .quit,
    ]

    private static let windowActions: [String: HostAction] = [
        "new_tab": .newTab, "close_window": .closeWindow, "previous_tab": .selectTab(.previous),
        "next_tab": .selectTab(.next), "last_tab": .selectTab(.last), "move_tab_to_new_window": .moveTabToNewWindow,
        "equalize_splits": .equalizeSplits, "toggle_split_zoom": .toggleSplitZoom,
        "toggle_fullscreen": .toggleFullscreen, "toggle_maximize": .toggleMaximize,
        "toggle_window_float_on_top": .toggleFloating, "reset_window_size": .resetWindowSize,
        "toggle_command_palette": .toggleCommandPalette, "toggle_background_opacity": .toggleBackgroundOpacity,
        "toggle_secure_input": .toggleSecureInput, "prompt_surface_title": .promptPaneTitle,
        // The app's prompt has no window title (Ghostty.Action.swift PromptTitle).
        "prompt_window_title": .promptPaneTitle, "prompt_tab_title": .promptTabTitle,
        "copy_title_to_clipboard": .copyTitle, "undo": .undo, "redo": .redo,
    ]

    private static let directions: [String: HostDirection] = [
        "up": .up, "top": .up, "down": .down, "bottom": .down, "left": .left, "right": .right,
    ]

    private func appAction(_ action: Action) -> HostAction? {
        guard action.name == "set_window_theme" else { return nil }
        let themes: [String: HostAction.WindowTheme] = [
            "config": .config, "system": .system, "light": .light, "dark": .dark,
        ]
        return themes[action.text].map(HostAction.setWindowTheme)
    }

    private func windowAction(_ action: Action) -> HostAction? {
        let value = action.text
        switch action.name {
        case "close_tab": return .closeTab(value == "other" ? .other : value == "right" ? .right : .this)
        case "goto_tab": return BindingActionParameter.number(value).map { .selectTab(.number($0)) }
        case "move_tab": return BindingActionParameter.number(value, as: Int.self).map { .moveTab(Int(Int32(clamping: $0))) }
        case "goto_window": return .focusWindow(next: value == "next")
        case "goto_split":
            if let direction = Self.directions[value] { return .focusSplit(.toward(direction)) }
            return .focusSplit(value == "previous" ? .previous : .next)
        case "new_split":
            let size = view.frame.size
            return .newSplit(Self.directions[value] ?? (size.width > size.height ? .right : .down))
        case "resize_split":
            let parts = value.split(separator: ",")
            guard parts.count == 2, let direction = Self.directions[String(parts[0])],
                  let amount = BindingActionParameter.number(parts[1], as: UInt16.self) else { return nil }
            return .resizeSplit(direction, amount)
        case "set_surface_title": return .setPaneTitle(value)
        case "set_tab_title": return .setTabTitle(value)
        case "inspector": return .inspector(value == "show" ? .show : value == "hide" ? .hide : .toggle)
        default: return nil
        }
    }

    // MARK: Work for the pane

    private func performPaneAction(_ action: Action) -> Bool {
        switch action.name {
        case "ignore", "show_gtk_inspector": return true
        case "close_surface":
            _ = delegate?.panePerform(.closePane)
            return true
        case "activate_key_table", "activate_key_table_once":
            guard let name = action.parameter,
                  keys.sequence.activateTable(name, once: action.name == "activate_key_table_once") else { return false }
            delegate?.paneSent(.keyTable(.activate(action.text)))
            return true
        case "deactivate_key_table":
            guard keys.sequence.deactivateTable() else { return false }
            delegate?.paneSent(.keyTable(.deactivate))
            return true
        case "deactivate_all_key_tables":
            guard keys.sequence.deactivateAllTables() else { return false }
            delegate?.paneSent(.keyTable(.deactivateAll))
            return true
        case "end_key_sequence":
            flushLeaders()
            keys.sequence.cancel()
            return true
        default: return performTerminalAction(action)
        }
    }

    private func performTerminalAction(_ action: Action) -> Bool {
        guard let pane = start() else { return false }
        var done = false
        attempt {
            done = try sends(action, to: pane) ?? scrolls(action, pane) ?? selects(action, pane)
                ?? resizesFont(action) ?? changesState(action, pane) ?? false
        }
        return done
    }

    // Each of these answers nil when the action is not one of its own.

    private func sends(_ action: Action, to pane: Pane) throws -> Bool? {
        let data = action.parameter ?? []
        switch action.name {
        case "csi", "esc":
            let bytes = Array((action.name == "csi" ? "\u{1b}[" : "\u{1b}").utf8) + data
            // The engine's buffer holds 128 bytes.
            guard bytes.count <= 128 else { return false }
            try pane.sendDirectly(bytes)
        case "text":
            guard let bytes = Self.unescaped(data) else { return true }
            try pane.sendDirectly(bytes)
        case "copy_url_to_clipboard":
            guard let link = try pane.shownLink() else { return false }
            let contents = [ClipboardContent(mime: "text/plain", data: Array(link.text.utf8))]
            _ = delegate?.panePerform(.copy(contents, .standard))
        case "paste_from_clipboard": return delegate?.panePerform(.paste(.standard)) == true
        case "paste_from_selection": return delegate?.panePerform(.paste(.selection)) == true
        default: return nil
        }
        return true
    }

    /// `config/string.zig` parse.
    private static func unescaped(_ data: [UInt8]) -> [UInt8]? {
        var tail = data[...], bytes: [UInt8] = []
        while let byte = tail.popFirst() {
            guard byte == UInt8(ascii: "\\") else { bytes.append(byte); continue }
            guard let escape = ConfigurationTheme.Reference.escape(&tail, decoding: true) else { return nil }
            bytes += escape
        }
        return bytes
    }

    private func scrolls(_ action: Action, _ pane: Pane) throws -> Bool? {
        let page = Int(pane.geometry.rows)
        switch action.name {
        case "scroll_to_top": try pane.scrollToTop()
        case "scroll_to_bottom": try pane.scrollToBottom()
        case "scroll_to_row": try pane.scroll(toRow: Int(clamping: action.number(as: UInt.self) ?? 0))
        case "scroll_page_up": try pane.scroll(by: -page)
        case "scroll_page_down": try pane.scroll(by: page)
        case "scroll_page_lines": try pane.scroll(by: action.number(as: Int.self) ?? 0)
        case "scroll_page_fractional": try pane.scroll(by: Int(saturating: Double((action.float ?? 0) * Float(page))))
        case "jump_to_prompt": try pane.jump(prompts: action.number(as: Int.self) ?? 0)
        case "scroll_to_selection": return try pane.scrollToSelection()
        default: return nil
        }
        return true
    }

    private static let adjustments: [String: GhosttySelectionAdjust] = [
        "left": GHOSTTY_SELECTION_ADJUST_LEFT, "right": GHOSTTY_SELECTION_ADJUST_RIGHT,
        "up": GHOSTTY_SELECTION_ADJUST_UP, "down": GHOSTTY_SELECTION_ADJUST_DOWN,
        "page_up": GHOSTTY_SELECTION_ADJUST_PAGE_UP, "page_down": GHOSTTY_SELECTION_ADJUST_PAGE_DOWN,
        "home": GHOSTTY_SELECTION_ADJUST_HOME, "end": GHOSTTY_SELECTION_ADJUST_END,
        "beginning_of_line": GHOSTTY_SELECTION_ADJUST_BEGINNING_OF_LINE,
        "end_of_line": GHOSTTY_SELECTION_ADJUST_END_OF_LINE,
    ]

    private func selects(_ action: Action, _ pane: Pane) throws -> Bool? {
        switch action.name {
        case "select_all":
            if try pane.selectAll() { copyOnSelect(try pane.copyOnSelect(), to: pane.inputSettings.copyOnSelect) }
        case "adjust_selection": return try Self.adjustments[action.text].map(pane.adjustSelection) ?? false
        case "copy_to_clipboard":
            guard let contents = try pane.copySelection(.init(rawValue: action.text) ?? .mixed) else { return false }
            _ = delegate?.panePerform(.copy(contents, .standard))
            if pane.inputSettings.clearsSelectionOnCopy { try pane.clearSelection() }
        case "write_screen_file": try writeFile(.screen, action, pane)
        case "write_scrollback_file": try writeFile(.history, action, pane)
        case "write_selection_file": try writeFile(.selection, action, pane)
        default: return nil
        }
        return true
    }

    /// Copy a finished selection where `copy-on-select` says.
    func copyOnSelect(_ contents: [ClipboardContent]?, to place: InputSettings.CopyOnSelect) {
        guard let contents else { return }
        let clipboards: [HostClipboard] = switch place {
        case .none: []
        case .primary: [.selection]
        case .clipboard: [.standard]
        case .both: [.standard, .selection]
        }
        for clipboard in clipboards { _ = delegate?.panePerform(.copy(contents, clipboard)) }
    }

    /// The parameter is what to do with the file's path and, after a comma, the format.
    private func writeFile(_ part: Pane.ScreenPart, _ action: Action, _ pane: Pane) throws {
        let choice = action.text.split(separator: ",")
        let format = choice.count > 1 ? Pane.CopyFormat(rawValue: String(choice[1])) ?? .plain : .plain
        guard let text = try pane.export(part, as: format) else { return }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        let file = folder.resolvingSymlinksInPath().appending(path: part.rawValue + (format == .html ? ".html" : ".txt"))
        guard FileManager.default.createFile(atPath: file.path, contents: Data(text.utf8),
                                             attributes: [.posixPermissions: 0o600]) else {
            throw VTError.host("The screen file could not be written")
        }
        switch choice.first {
        case "copy":
            let contents = [ClipboardContent(mime: "text/plain", data: Array(file.path.utf8))]
            _ = delegate?.panePerform(.copy(contents, .standard))
        case "open": delegate?.paneSent(.openURL(file.path, format == .html ? .html : .text))
        default: pane.write(Array(file.path.utf8))
        }
    }

    private func resizesFont(_ action: Action) -> Bool? {
        guard let points = fontSize else { return nil }
        let change = CGFloat(max(0, min(255, action.float ?? 0)))
        switch action.name {
        case "increase_font_size": setFontSize(min(255, points + change))
        case "decrease_font_size": setFontSize(max(1, points - change))
        case "set_font_size": setFontSize(max(1, change))
        case "reset_font_size": setFontSize(settings.resolved(scheme).face.points)
        default: return nil
        }
        fontAdjusted = action.name != "reset_font_size"
        return true
    }

    func setFontSize(_ points: CGFloat) {
        guard let content else { return }
        content.setPoints(points)
        guard let cell = content.physical?.font else { return }
        delegate?.paneSent(.cellSize(width: UInt32(cell.width), height: UInt32(cell.height)))
    }

    private func changesState(_ action: Action, _ pane: Pane) throws -> Bool? {
        switch action.name {
        case "reset": pane.reset()
        case "clear_screen": return try pane.clearScreen()
        case "toggle_readonly":
            pane.readOnly.toggle()
            delegate?.paneSent(.readOnly(pane.readOnly))
        case "toggle_mouse_reporting": pane.inputSettings.reportsMouse.toggle()
        case "start_search": delegate?.paneSent(.searchStarted(needle: ""))
        case "search_selection":
            guard let text = try pane.selectionText() else { return false }
            delegate?.paneSent(.searchStarted(needle: text))
        case "search": return search(action.text)
        case "navigate_search": return selectMatch(next: action.text == "next")
        case "end_search":
            let ended = search("")
            delegate?.paneSent(.searchEnded)
            return ended
        default: return nil
        }
        return true
    }
}

extension BindingDeclaration.Action {
    var text: String { String(decoding: parameter ?? [], as: UTF8.self) }
    var float: Float? { ConfigurationFloat.spelling(text).flatMap(Float.init) }
    func number<T: FixedWidthInteger>(as _: T.Type) -> T? { BindingActionParameter.number(text) }
}
