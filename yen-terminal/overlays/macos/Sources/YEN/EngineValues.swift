#if !YEN_WITHOUT_ENGINE
import AppKit
import SwiftUI
import YENKit

// Every conversion between the app's values and the engine's C types. It goes with the engine.

// MARK: Strings

extension YEN {
    class AllocatedString {
        private let cString: yen_string_s

        init(_ c: yen_string_s) {
            self.cString = c
        }

        var string: String {
            guard let ptr = cString.ptr else { return "" }
            let data = Data(bytes: ptr, count: Int(cString.len))
            return String(data: data, encoding: .utf8) ?? ""
        }

        deinit {
            yen_string_free(cString)
        }
    }
}

// MARK: Actions

extension YEN.Action.ColorChange {
    init(c: yen_action_color_change_s) {
        kind = switch c.kind {
        case YEN_ACTION_COLOR_KIND_FOREGROUND: .foreground
        case YEN_ACTION_COLOR_KIND_BACKGROUND: .background
        case YEN_ACTION_COLOR_KIND_CURSOR: .cursor
        default: .palette(index: UInt8(c.kind.rawValue))
        }
        color = Color(red: Double(c.r) / 255, green: Double(c.g) / 255, blue: Double(c.b) / 255)
    }
}

extension YEN.Action.MoveTab {
    init(c: yen_action_move_tab_s) { self.init(amount: c.amount) }
}

extension YEN.Action.OpenURL {
    init(c: yen_action_open_url_s) {
        kind = switch c.kind {
        case YEN_ACTION_OPEN_URL_KIND_TEXT: .text
        case YEN_ACTION_OPEN_URL_KIND_HTML: .html
        case YEN_ACTION_OPEN_URL_KIND_OSC8: .osc8
        default: .unknown
        }
        url = String(data: Data(bytes: c.url, count: Int(c.len)), encoding: .utf8) ?? ""
    }
}

extension YEN.Action.ProgressReport {
    init(c: yen_action_progress_report_s) {
        state = switch c.state {
        case YEN_PROGRESS_STATE_SET: .set
        case YEN_PROGRESS_STATE_ERROR: .error
        case YEN_PROGRESS_STATE_INDETERMINATE: .indeterminate
        case YEN_PROGRESS_STATE_PAUSE: .pause
        default: .remove
        }
        progress = c.progress >= 0 ? UInt8(c.progress) : nil
    }
}

extension YEN.Action.Scrollbar {
    init(c: yen_action_scrollbar_s) { self.init(total: c.total, offset: c.offset, len: c.len) }
}

extension YEN.Action.StartSearch {
    init(c: yen_action_start_search_s) { self.init(needle: String(cString: c.needle)) }
}

extension YEN.Action.PromptTitle {
    init(_ c: yen_action_prompt_title_e) { self = c == YEN_PROMPT_TITLE_TAB ? .tab : .surface }
}

extension YEN.Action.KeyTable {
    init?(c: yen_action_key_table_s) {
        switch c.tag {
        case YEN_KEY_TABLE_ACTIVATE:
            let data = Data(bytes: c.value.activate.name, count: c.value.activate.len)
            self = .activate(name: String(data: data, encoding: .utf8) ?? "")
        case YEN_KEY_TABLE_DEACTIVATE: self = .deactivate
        case YEN_KEY_TABLE_DEACTIVATE_ALL: self = .deactivateAll
        default: return nil
        }
    }
}

extension YEN.SetFloatWIndow {
    static func from(_ c: yen_action_float_window_e) -> Self? {
        switch c {
        case YEN_FLOAT_WINDOW_ON: .on
        case YEN_FLOAT_WINDOW_OFF: .off
        case YEN_FLOAT_WINDOW_TOGGLE: .toggle
        default: nil
        }
    }
}

extension YEN.SetSecureInput {
    static func from(_ c: yen_action_secure_input_e) -> Self? {
        switch c {
        case YEN_SECURE_INPUT_ON: .on
        case YEN_SECURE_INPUT_OFF: .off
        case YEN_SECURE_INPUT_TOGGLE: .toggle
        default: nil
        }
    }
}

extension YEN.SplitFocusDirection {
    static func from(direction: yen_action_goto_split_e) -> Self? {
        switch direction {
        case YEN_GOTO_SPLIT_PREVIOUS: .previous
        case YEN_GOTO_SPLIT_NEXT: .next
        case YEN_GOTO_SPLIT_UP: .up
        case YEN_GOTO_SPLIT_DOWN: .down
        case YEN_GOTO_SPLIT_LEFT: .left
        case YEN_GOTO_SPLIT_RIGHT: .right
        default: nil
        }
    }

    func toNative() -> yen_action_goto_split_e {
        switch self {
        case .previous: YEN_GOTO_SPLIT_PREVIOUS
        case .next: YEN_GOTO_SPLIT_NEXT
        case .up: YEN_GOTO_SPLIT_UP
        case .down: YEN_GOTO_SPLIT_DOWN
        case .left: YEN_GOTO_SPLIT_LEFT
        case .right: YEN_GOTO_SPLIT_RIGHT
        }
    }
}

extension YEN.SplitResizeDirection {
    static func from(direction: yen_action_resize_split_direction_e) -> Self? {
        switch direction {
        case YEN_RESIZE_SPLIT_UP: .up
        case YEN_RESIZE_SPLIT_DOWN: .down
        case YEN_RESIZE_SPLIT_LEFT: .left
        case YEN_RESIZE_SPLIT_RIGHT: .right
        default: nil
        }
    }

    func toNative() -> yen_action_resize_split_direction_e {
        switch self {
        case .up: YEN_RESIZE_SPLIT_UP
        case .down: YEN_RESIZE_SPLIT_DOWN
        case .left: YEN_RESIZE_SPLIT_LEFT
        case .right: YEN_RESIZE_SPLIT_RIGHT
        }
    }
}

extension YEN.Command {
    init(cValue: yen_command_s) {
        self.init(title: String(cString: cValue.title), description: String(cString: cValue.description),
                  action: String(cString: cValue.action), actionKey: String(cString: cValue.action_key))
    }
}

// MARK: Clipboard

extension YEN.ClipboardContent {
    static func from(content: yen_clipboard_content_s) -> Self {
        .init(mime: String(cString: content.mime), data: Data(bytes: content.data, count: content.len))
    }
}

extension YEN.ClipboardRequest {
    static func from(request: yen_clipboard_request_e) -> Self? {
        switch request {
        case YEN_CLIPBOARD_REQUEST_PASTE: .paste
        case YEN_CLIPBOARD_REQUEST_OSC_52_READ: .osc_52_read
        case YEN_CLIPBOARD_REQUEST_OSC_52_WRITE: .osc_52_write
        case YEN_CLIPBOARD_REQUEST_KITTY_READ: .kitty_read
        case YEN_CLIPBOARD_REQUEST_KITTY_WRITE: .kitty_write
        default: nil
        }
    }
}

// MARK: Panes

extension YEN.CursorShape {
    /// Nil for a shape that the app cannot show.
    init?(_ c: yen_action_mouse_shape_e) {
        switch c {
        case YEN_MOUSE_SHAPE_DEFAULT: self = .default
        case YEN_MOUSE_SHAPE_TEXT: self = .text
        case YEN_MOUSE_SHAPE_GRAB: self = .grab
        case YEN_MOUSE_SHAPE_GRABBING: self = .grabbing
        case YEN_MOUSE_SHAPE_POINTER: self = .pointer
        case YEN_MOUSE_SHAPE_W_RESIZE: self = .resizeLeft
        case YEN_MOUSE_SHAPE_E_RESIZE: self = .resizeRight
        case YEN_MOUSE_SHAPE_N_RESIZE: self = .resizeUp
        case YEN_MOUSE_SHAPE_S_RESIZE: self = .resizeDown
        case YEN_MOUSE_SHAPE_NS_RESIZE: self = .resizeUpDown
        case YEN_MOUSE_SHAPE_EW_RESIZE: self = .resizeLeftRight
        case YEN_MOUSE_SHAPE_VERTICAL_TEXT: self = .verticalText
        case YEN_MOUSE_SHAPE_CONTEXT_MENU: self = .contextMenu
        case YEN_MOUSE_SHAPE_CROSSHAIR: self = .crosshair
        case YEN_MOUSE_SHAPE_NOT_ALLOWED: self = .notAllowed
        default: return nil
        }
    }
}

extension YEN.SurfaceContext {
    init(_ c: yen_surface_context_e) {
        self = switch c {
        case YEN_SURFACE_CONTEXT_TAB: .tab
        case YEN_SURFACE_CONTEXT_SPLIT: .split
        default: .window
        }
    }

    var cContext: yen_surface_context_e {
        switch self {
        case .window: YEN_SURFACE_CONTEXT_WINDOW
        case .tab: YEN_SURFACE_CONTEXT_TAB
        case .split: YEN_SURFACE_CONTEXT_SPLIT
        }
    }
}

extension YEN.SurfaceConfiguration {
    init(from config: yen_surface_config_s) {
        self.init()
        fontSize = config.font_size
        workingDirectory = config.working_directory.flatMap { String(cString: $0, encoding: .utf8) }
        command = config.command.flatMap { String(cString: $0, encoding: .utf8) }
        for variable in UnsafeBufferPointer(start: config.env_vars, count: config.env_vars == nil ? 0 : config.env_var_count) {
            if let key = String(cString: variable.key, encoding: .utf8),
               let value = String(cString: variable.value, encoding: .utf8) {
                environmentVariables[key] = value
            }
        }
        context = .init(config.context)
    }

    /// Provides a C-compatible yen configuration within a closure. The configuration
    /// and all its string pointers are only valid within the closure.
    func withCValue<T>(view: YEN.SurfaceView, _ body: (inout yen_surface_config_s) throws -> T) rethrows -> T {
        var config = yen_surface_config_new()
        config.userdata = Unmanaged.passUnretained(view).toOpaque()
        config.platform_tag = YEN_PLATFORM_MACOS
        config.platform = yen_platform_u(macos: yen_platform_macos_s(
            nsview: Unmanaged.passUnretained(view).toOpaque()
        ))
        config.scale_factor = NSScreen.main.map { Double($0.backingScaleFactor) } ?? 1

        // Zero is our default value that means to inherit the font size.
        config.font_size = fontSize ?? 0

        // Set wait after command
        config.wait_after_command = waitAfterCommand

        // Set context
        config.context = context.cContext

        // Use withCString to ensure strings remain valid for the duration of the closure
        return try workingDirectory.withCString { cWorkingDir in
            config.working_directory = cWorkingDir

            return try command.withCString { cCommand in
                config.command = cCommand

                return try initialInput.withCString { cInput in
                    config.initial_input = cInput

                    // Convert dictionary to arrays for easier processing
                    let keys = Array(environmentVariables.keys)
                    let values = Array(environmentVariables.values)

                    // Create C strings for all keys and values
                    return try keys.withCStrings { keyCStrings in
                        return try values.withCStrings { valueCStrings in
                            // Create array of yen_env_var_s
                            var envVars = [yen_env_var_s]()
                            envVars.reserveCapacity(environmentVariables.count)
                            for i in 0..<environmentVariables.count {
                                envVars.append(yen_env_var_s(
                                    key: keyCStrings[i],
                                    value: valueCStrings[i]
                                ))
                            }

                            return try envVars.withUnsafeMutableBufferPointer { buffer in
                                config.env_vars = buffer.baseAddress
                                config.env_var_count = environmentVariables.count
                                return try body(&config)
                            }
                        }
                    }
                }
            }
        }
    }
}

// MARK: Input

extension YEN {
    /// The modifiers as the engine's inspector and `flagsChanged` read them.
    static func yenMods(_ flags: NSEvent.ModifierFlags) -> yen_input_mods_e { Input.Mods(nsFlags: flags).cMods }
    static func eventModifierFlags(mods: yen_input_mods_e) -> NSEvent.ModifierFlags { Input.Mods(cMods: mods).nsFlags }
}

extension YEN.Input.Mods {
    init(cMods: yen_input_mods_e) { self.init(rawValue: cMods.rawValue) }
    var cMods: yen_input_mods_e { yen_input_mods_e(rawValue) }
}

extension YEN.Input.BindingFlags {
    init(cFlags: yen_binding_flags_e) { self.init(rawValue: cFlags.rawValue) }
}

extension YEN.Input.ScrollMods {
    var cScrollMods: yen_input_scroll_mods_t { rawValue }
}

extension YEN.Input.Action {
    var cAction: yen_input_action_e {
        switch self {
        case .release: YEN_ACTION_RELEASE
        case .press: YEN_ACTION_PRESS
        case .repeat: YEN_ACTION_REPEAT
        }
    }
}

extension YEN.Input.MouseState {
    var cMouseState: yen_input_mouse_state_e {
        switch self {
        case .release: YEN_MOUSE_RELEASE
        case .press: YEN_MOUSE_PRESS
        }
    }
}

extension YEN.Input.MouseButton {
    var cMouseButton: yen_input_mouse_button_e {
        switch self {
        case .unknown: YEN_MOUSE_UNKNOWN
        case .left: YEN_MOUSE_LEFT
        case .right: YEN_MOUSE_RIGHT
        case .middle: YEN_MOUSE_MIDDLE
        case .four: YEN_MOUSE_FOUR
        case .five: YEN_MOUSE_FIVE
        case .six: YEN_MOUSE_SIX
        case .seven: YEN_MOUSE_SEVEN
        case .eight: YEN_MOUSE_EIGHT
        case .nine: YEN_MOUSE_NINE
        case .ten: YEN_MOUSE_TEN
        case .eleven: YEN_MOUSE_ELEVEN
        }
    }
}

extension YEN.Input.RawKey {
    /// The engine borrows the text only for the call.
    func withCValue<T>(_ body: (yen_input_key_s) -> T) -> T {
        var key = yen_input_key_s()
        key.action = action.cAction
        key.keycode = keyCode
        key.mods = mods.cMods
        key.consumed_mods = consumedMods.cMods
        key.unshifted_codepoint = unshiftedCodepoint
        key.composing = composing
        guard let text else { return body(key) }
        return text.withCString {
            key.text = $0
            return body(key)
        }
    }
}

extension NSEvent {
    /// This key without its text, which the caller must hold for the call.
    func yenKeyEvent(_ action: yen_input_action_e) -> yen_input_key_s {
        var key = YEN.Input.RawKey(self, action: .press).withCValue { $0 }
        key.action = action
        return key
    }
}

extension yen_input_key_e: @retroactive Hashable {}

extension YEN.Input.Key {
    init?(cKey: yen_input_key_e) {
        guard let key = Self.allCases.first(where: { $0.cKey == cKey }) else { return nil }
        self = key
    }

    var cKey: yen_input_key_e {
        switch self {
        // Writing System Keys
        case .backquote: YEN_KEY_BACKQUOTE
        case .backslash: YEN_KEY_BACKSLASH
        case .bracketLeft: YEN_KEY_BRACKET_LEFT
        case .bracketRight: YEN_KEY_BRACKET_RIGHT
        case .comma: YEN_KEY_COMMA
        case .digit0: YEN_KEY_DIGIT_0
        case .digit1: YEN_KEY_DIGIT_1
        case .digit2: YEN_KEY_DIGIT_2
        case .digit3: YEN_KEY_DIGIT_3
        case .digit4: YEN_KEY_DIGIT_4
        case .digit5: YEN_KEY_DIGIT_5
        case .digit6: YEN_KEY_DIGIT_6
        case .digit7: YEN_KEY_DIGIT_7
        case .digit8: YEN_KEY_DIGIT_8
        case .digit9: YEN_KEY_DIGIT_9
        case .equal: YEN_KEY_EQUAL
        case .intlBackslash: YEN_KEY_INTL_BACKSLASH
        case .intlRo: YEN_KEY_INTL_RO
        case .intlYen: YEN_KEY_INTL_YEN
        case .a: YEN_KEY_A
        case .b: YEN_KEY_B
        case .c: YEN_KEY_C
        case .d: YEN_KEY_D
        case .e: YEN_KEY_E
        case .f: YEN_KEY_F
        case .g: YEN_KEY_G
        case .h: YEN_KEY_H
        case .i: YEN_KEY_I
        case .j: YEN_KEY_J
        case .k: YEN_KEY_K
        case .l: YEN_KEY_L
        case .m: YEN_KEY_M
        case .n: YEN_KEY_N
        case .o: YEN_KEY_O
        case .p: YEN_KEY_P
        case .q: YEN_KEY_Q
        case .r: YEN_KEY_R
        case .s: YEN_KEY_S
        case .t: YEN_KEY_T
        case .u: YEN_KEY_U
        case .v: YEN_KEY_V
        case .w: YEN_KEY_W
        case .x: YEN_KEY_X
        case .y: YEN_KEY_Y
        case .z: YEN_KEY_Z
        case .minus: YEN_KEY_MINUS
        case .period: YEN_KEY_PERIOD
        case .quote: YEN_KEY_QUOTE
        case .semicolon: YEN_KEY_SEMICOLON
        case .slash: YEN_KEY_SLASH

        // Functional Keys
        case .altLeft: YEN_KEY_ALT_LEFT
        case .altRight: YEN_KEY_ALT_RIGHT
        case .backspace: YEN_KEY_BACKSPACE
        case .capsLock: YEN_KEY_CAPS_LOCK
        case .contextMenu: YEN_KEY_CONTEXT_MENU
        case .controlLeft: YEN_KEY_CONTROL_LEFT
        case .controlRight: YEN_KEY_CONTROL_RIGHT
        case .enter: YEN_KEY_ENTER
        case .metaLeft: YEN_KEY_META_LEFT
        case .metaRight: YEN_KEY_META_RIGHT
        case .shiftLeft: YEN_KEY_SHIFT_LEFT
        case .shiftRight: YEN_KEY_SHIFT_RIGHT
        case .space: YEN_KEY_SPACE
        case .tab: YEN_KEY_TAB
        case .convert: YEN_KEY_CONVERT
        case .kanaMode: YEN_KEY_KANA_MODE
        case .nonConvert: YEN_KEY_NON_CONVERT

        // Control Pad Section
        case .delete: YEN_KEY_DELETE
        case .end: YEN_KEY_END
        case .help: YEN_KEY_HELP
        case .home: YEN_KEY_HOME
        case .insert: YEN_KEY_INSERT
        case .pageDown: YEN_KEY_PAGE_DOWN
        case .pageUp: YEN_KEY_PAGE_UP

        // Arrow Pad Section
        case .arrowDown: YEN_KEY_ARROW_DOWN
        case .arrowLeft: YEN_KEY_ARROW_LEFT
        case .arrowRight: YEN_KEY_ARROW_RIGHT
        case .arrowUp: YEN_KEY_ARROW_UP

        // Numpad Section
        case .numLock: YEN_KEY_NUM_LOCK
        case .numpad0: YEN_KEY_NUMPAD_0
        case .numpad1: YEN_KEY_NUMPAD_1
        case .numpad2: YEN_KEY_NUMPAD_2
        case .numpad3: YEN_KEY_NUMPAD_3
        case .numpad4: YEN_KEY_NUMPAD_4
        case .numpad5: YEN_KEY_NUMPAD_5
        case .numpad6: YEN_KEY_NUMPAD_6
        case .numpad7: YEN_KEY_NUMPAD_7
        case .numpad8: YEN_KEY_NUMPAD_8
        case .numpad9: YEN_KEY_NUMPAD_9
        case .numpadAdd: YEN_KEY_NUMPAD_ADD
        case .numpadBackspace: YEN_KEY_NUMPAD_BACKSPACE
        case .numpadClear: YEN_KEY_NUMPAD_CLEAR
        case .numpadClearEntry: YEN_KEY_NUMPAD_CLEAR_ENTRY
        case .numpadComma: YEN_KEY_NUMPAD_COMMA
        case .numpadDecimal: YEN_KEY_NUMPAD_DECIMAL
        case .numpadDivide: YEN_KEY_NUMPAD_DIVIDE
        case .numpadEnter: YEN_KEY_NUMPAD_ENTER
        case .numpadEqual: YEN_KEY_NUMPAD_EQUAL
        case .numpadMemoryAdd: YEN_KEY_NUMPAD_MEMORY_ADD
        case .numpadMemoryClear: YEN_KEY_NUMPAD_MEMORY_CLEAR
        case .numpadMemoryRecall: YEN_KEY_NUMPAD_MEMORY_RECALL
        case .numpadMemoryStore: YEN_KEY_NUMPAD_MEMORY_STORE
        case .numpadMemorySubtract: YEN_KEY_NUMPAD_MEMORY_SUBTRACT
        case .numpadMultiply: YEN_KEY_NUMPAD_MULTIPLY
        case .numpadParenLeft: YEN_KEY_NUMPAD_PAREN_LEFT
        case .numpadParenRight: YEN_KEY_NUMPAD_PAREN_RIGHT
        case .numpadSubtract: YEN_KEY_NUMPAD_SUBTRACT
        case .numpadSeparator: YEN_KEY_NUMPAD_SEPARATOR
        case .numpadUp: YEN_KEY_NUMPAD_UP
        case .numpadDown: YEN_KEY_NUMPAD_DOWN
        case .numpadRight: YEN_KEY_NUMPAD_RIGHT
        case .numpadLeft: YEN_KEY_NUMPAD_LEFT
        case .numpadBegin: YEN_KEY_NUMPAD_BEGIN
        case .numpadHome: YEN_KEY_NUMPAD_HOME
        case .numpadEnd: YEN_KEY_NUMPAD_END
        case .numpadInsert: YEN_KEY_NUMPAD_INSERT
        case .numpadDelete: YEN_KEY_NUMPAD_DELETE
        case .numpadPageUp: YEN_KEY_NUMPAD_PAGE_UP
        case .numpadPageDown: YEN_KEY_NUMPAD_PAGE_DOWN

        // Function Section
        case .escape: YEN_KEY_ESCAPE
        case .f1: YEN_KEY_F1
        case .f2: YEN_KEY_F2
        case .f3: YEN_KEY_F3
        case .f4: YEN_KEY_F4
        case .f5: YEN_KEY_F5
        case .f6: YEN_KEY_F6
        case .f7: YEN_KEY_F7
        case .f8: YEN_KEY_F8
        case .f9: YEN_KEY_F9
        case .f10: YEN_KEY_F10
        case .f11: YEN_KEY_F11
        case .f12: YEN_KEY_F12
        case .f13: YEN_KEY_F13
        case .f14: YEN_KEY_F14
        case .f15: YEN_KEY_F15
        case .f16: YEN_KEY_F16
        case .f17: YEN_KEY_F17
        case .f18: YEN_KEY_F18
        case .f19: YEN_KEY_F19
        case .f20: YEN_KEY_F20
        case .f21: YEN_KEY_F21
        case .f22: YEN_KEY_F22
        case .f23: YEN_KEY_F23
        case .f24: YEN_KEY_F24
        case .f25: YEN_KEY_F25
        case .fn: YEN_KEY_FN
        case .fnLock: YEN_KEY_FN_LOCK
        case .printScreen: YEN_KEY_PRINT_SCREEN
        case .scrollLock: YEN_KEY_SCROLL_LOCK
        case .pause: YEN_KEY_PAUSE

        // Media Keys
        case .browserBack: YEN_KEY_BROWSER_BACK
        case .browserFavorites: YEN_KEY_BROWSER_FAVORITES
        case .browserForward: YEN_KEY_BROWSER_FORWARD
        case .browserHome: YEN_KEY_BROWSER_HOME
        case .browserRefresh: YEN_KEY_BROWSER_REFRESH
        case .browserSearch: YEN_KEY_BROWSER_SEARCH
        case .browserStop: YEN_KEY_BROWSER_STOP
        case .eject: YEN_KEY_EJECT
        case .launchApp1: YEN_KEY_LAUNCH_APP_1
        case .launchApp2: YEN_KEY_LAUNCH_APP_2
        case .launchMail: YEN_KEY_LAUNCH_MAIL
        case .mediaPlayPause: YEN_KEY_MEDIA_PLAY_PAUSE
        case .mediaSelect: YEN_KEY_MEDIA_SELECT
        case .mediaStop: YEN_KEY_MEDIA_STOP
        case .mediaTrackNext: YEN_KEY_MEDIA_TRACK_NEXT
        case .mediaTrackPrevious: YEN_KEY_MEDIA_TRACK_PREVIOUS
        case .power: YEN_KEY_POWER
        case .sleep: YEN_KEY_SLEEP
        case .audioVolumeDown: YEN_KEY_AUDIO_VOLUME_DOWN
        case .audioVolumeMute: YEN_KEY_AUDIO_VOLUME_MUTE
        case .audioVolumeUp: YEN_KEY_AUDIO_VOLUME_UP
        case .wakeUp: YEN_KEY_WAKE_UP

        // Legacy, Non-standard, and Special Keys
        case .copy: YEN_KEY_COPY
        case .cut: YEN_KEY_CUT
        case .paste: YEN_KEY_PASTE
        }
    }
}

extension TabDestination {
    init?(_ tab: yen_action_goto_tab_e) {
        switch tab {
        case YEN_GOTO_TAB_PREVIOUS: self = .previous
        case YEN_GOTO_TAB_NEXT: self = .next
        case YEN_GOTO_TAB_LAST: self = .last
        default:
            guard tab.rawValue > 0 else { return nil }
            self = .number(Int(tab.rawValue))
        }
    }
}

extension TerminalCommand.Direction {
    init?(native: yen_action_split_direction_e) {
        switch native {
        case YEN_SPLIT_DIRECTION_LEFT: self = .left
        case YEN_SPLIT_DIRECTION_RIGHT: self = .right
        case YEN_SPLIT_DIRECTION_UP: self = .up
        case YEN_SPLIT_DIRECTION_DOWN: self = .down
        default: return nil
        }
    }
}

extension QuickTerminalSize {
    init(from cStruct: yen_config_quick_terminal_size_s) {
        self.primary = Size(from: cStruct.primary)
        self.secondary = Size(from: cStruct.secondary)
    }
}

extension QuickTerminalSize.Size {
    init?(from cStruct: yen_quick_terminal_size_s) {
        switch cStruct.tag {
        case YEN_QUICK_TERMINAL_SIZE_NONE:
            return nil
        case YEN_QUICK_TERMINAL_SIZE_PERCENTAGE:
            self = .percentage(cStruct.value.percentage)
        case YEN_QUICK_TERMINAL_SIZE_PIXELS:
            self = .pixels(cStruct.value.pixels)
        default:
            assertionFailure()
            return nil
        }
    }
}

extension NSColor {
    /// Create a color from a YEN color.
    convenience init(yen: yen_config_color_s) {
        let red = Double(yen.r) / 255
        let green = Double(yen.g) / 255
        let blue = Double(yen.b) / 255
        self.init(red: red, green: green, blue: blue, alpha: 1)
    }
}

extension NSPasteboard {
    /// The pasteboard for the YEN enum type. Returns nil for locations
    /// macOS can't serve; callers report those as unsupported.
    static func yen(_ clipboard: yen_clipboard_e) -> NSPasteboard? {
        switch clipboard {
        case YEN_CLIPBOARD_STANDARD:
            return Self.general

        case YEN_CLIPBOARD_SELECTION:
            return Self.yenSelection

        case YEN_CLIPBOARD_PRIMARY:
            // macOS has no primary selection.
            return nil

        default:
            return nil
        }
    }
}
#endif
