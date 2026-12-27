/// One declaration for a single binding set. Table names and configuration resets belong to the caller.
struct BindingDeclaration: Sendable {
    enum ParseError: Error, Equatable { case invalidFormat, invalidAction }
    enum Flag: String, Sendable { case all, global, unconsumed, performable }
    enum Target: Sendable {
        case triggers([BindingTrigger.Parsed])
        case chain
    }

    let target: Target
    let flags: Set<Flag>
    let action: Action

    init(_ input: String) throws(ParseError) {
        try self.init(bytes: input.utf8)
    }

    init(bytes: some Collection<UInt8>) throws(ParseError) {
        var input = Array(bytes)[...]
        flags = try Self.takeFlags(from: &input)
        guard let separator = Self.separator(in: input) else { throw .invalidFormat }
        let lhs = input[..<separator]
        let chain = lhs.elementsEqual("chain".utf8)
        guard !chain || flags.isEmpty else { throw .invalidFormat }

        // The engine reports action errors before it advances the trigger iterator.
        action = try Action(input[(separator + 1)...])
        if chain {
            target = .chain
            return
        }

        let parts = lhs.split(separator: UInt8(ascii: ">"), omittingEmptySubsequences: false)
        if parts.count > 1 && (flags.contains(.global) || flags.contains(.all)) { throw .invalidFormat }
        // Each key nests one table, and freeing about 2000 of them overflows the stack of a thread.
        guard parts.count <= 512 else { throw .invalidFormat }
        var triggers: [BindingTrigger.Parsed] = []
        for part in parts {
            do { triggers.append(try BindingTrigger.parse(bytes: part)) }
            catch { throw .invalidFormat }
        }
        target = .triggers(triggers)
    }

    private static func takeFlags(from input: inout ArraySlice<UInt8>) throws(ParseError) -> Set<Flag> {
        var flags: Set<Flag> = []
        while let colon = input.firstIndex(of: UInt8(ascii: ":")) {
            let prefix = String(decoding: input[..<colon], as: UTF8.self)
            guard let flag = Flag(rawValue: prefix) else { break }
            guard flags.insert(flag).inserted else { throw .invalidFormat }
            input = input[(colon + 1)...]
        }
        return flags
    }

    private static func separator(in input: ArraySlice<UInt8>) -> Int? {
        // In "=+ctrl" and "ctrl+==text:..." the first equals sign is the key.
        for i in input.indices where input[i] == UInt8(ascii: "=") {
            if i + 1 == input.endIndex { return i }
            let next = input[i + 1]
            if next != UInt8(ascii: "+") && next != UInt8(ascii: "=") { return i }
        }
        return nil
    }

    struct Action: Sendable {
        let raw: [UInt8]
        let name: String

        var parameter: [UInt8]? {
            let length = name.utf8.count
            return raw.count == length ? nil : Array(raw[(length + 1)...])
        }

        init(_ bytes: ArraySlice<UInt8>) throws(ParseError) {
            let colon = bytes.firstIndex(of: UInt8(ascii: ":"))
            let tag = bytes[..<(colon ?? bytes.endIndex)]
            guard !tag.isEmpty else { throw .invalidFormat }
            name = String(decoding: tag, as: UTF8.self)
            raw = Array(bytes)
            switch name {
            case "ignore", "unbind", "reset", "paste_from_clipboard", "paste_from_selection",
                 "copy_url_to_clipboard", "copy_title_to_clipboard", "reset_font_size", "search_selection",
                 "start_search", "end_search", "clear_screen", "select_all", "scroll_to_top", "scroll_to_bottom",
                 "scroll_to_selection", "scroll_page_up", "scroll_page_down", "new_window", "new_tab",
                 "previous_tab", "next_tab", "last_tab", "move_tab_to_new_window", "toggle_tab_overview",
                 "prompt_surface_title", "prompt_tab_title", "prompt_window_title", "toggle_split_zoom",
                 "toggle_readonly", "equalize_splits", "reset_window_size", "show_gtk_inspector",
                 "show_on_screen_keyboard", "reload_config", "close_surface", "close_window", "close_all_windows",
                 "toggle_maximize", "toggle_fullscreen", "toggle_window_decorations", "toggle_window_float_on_top",
                 "toggle_secure_input", "toggle_mouse_reporting", "toggle_command_palette", "toggle_quick_terminal",
                 "toggle_visibility", "toggle_background_opacity", "check_for_updates", "undo", "redo",
                 "end_key_sequence", "deactivate_key_table", "deactivate_all_key_tables", "quit":
                guard colon == nil else { throw .invalidFormat }
            case "csi", "esc", "text", "search", "set_surface_title", "set_tab_title", "set_window_title",
                 "activate_key_table", "activate_key_table_once":
                guard colon != nil else { throw .invalidFormat }
            default:
                try BindingActionParameter.validate(name, parameter: colon.map { bytes[($0 + 1)...] })
            }
        }
    }
}
