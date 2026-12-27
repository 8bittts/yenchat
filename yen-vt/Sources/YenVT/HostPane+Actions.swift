import CoreGraphics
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
    public var fontSize: CGFloat? { content?.physical?.points }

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
        case "move_tab": return BindingActionParameter.number(value).map(HostAction.moveTab)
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
        default: return false
        }
    }
}

extension BindingDeclaration.Action {
    var text: String { String(decoding: parameter ?? [], as: UTF8.self) }
}
