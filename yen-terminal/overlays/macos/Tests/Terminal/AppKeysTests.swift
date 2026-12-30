#if YEN_VT_DEBUG
import AppKit
import Testing
import YENKit
import YenVT
@testable import YEN

/// What an `EngineApp` did, because its C callback can hold nothing.
nonisolated(unsafe) private var performed: [String] = []

/// The engine's app object without the app: it has no pane, and what it asks for is only written down.
@MainActor
private final class EngineApp {
    let config: yen_config_t, app: yen_app_t

    init(_ path: String) throws {
        config = try #require(yen_config_new())
        yen_config_load_file(config, path)
        yen_config_finalize(config)
        var runtime = yen_runtime_config_s(
            userdata: nil, supports_selection_clipboard: true, wakeup_cb: { _ in },
            action_cb: { _, _, action in
                performed += YEN.engineWork(action)
                return true
            },
            read_clipboard_cb: { _, _, _, _, _, _ in YEN_CLIPBOARD_READ_UNAVAILABLE },
            confirm_read_clipboard_cb: { _, _, _, _ in }, write_clipboard_cb: { _, _, _, _, _ in }, close_surface_cb: { _, _ in })
        app = try #require(yen_app_new(&runtime, config))
    }

    isolated deinit {
        yen_app_free(app)
        yen_config_free(config)
    }

    /// As `handleKeyPress` asks the engine. No answer means that the key is not the app's own.
    func work(for event: NSEvent, bindingsOnly: Bool, appIsActive: Bool) -> [String]? {
        performed = []
        yen_app_set_focus(app, appIsActive)
        performed = []
        var key = event.yenKeyEvent(YEN_ACTION_PRESS)
        guard bindingsOnly else { return yen_app_key(app, key) ? performed : nil }
        return (event.characters ?? "").withCString {
            key.text = $0
            return yen_config_key_is_binding(config, key) && yen_app_key(app, key) ? performed : nil
        }
    }
}

private extension YEN {
    static func engineWork(_ action: yen_action_s) -> [String] {
        switch action.tag {
        case YEN_ACTION_QUIT: ["quit"]
        case YEN_ACTION_NEW_WINDOW: ["newWindow"]
        case YEN_ACTION_CLOSE_ALL_WINDOWS: ["closeAllWindows"]
        case YEN_ACTION_TOGGLE_QUICK_TERMINAL: ["toggleQuickTerminal"]
        case YEN_ACTION_TOGGLE_VISIBILITY: ["toggleVisibility"]
        case YEN_ACTION_CHECK_FOR_UPDATES: ["checkForUpdates"]
        case YEN_ACTION_RELOAD_CONFIG: ["reloadConfig"]
        case YEN_ACTION_OPEN_CONFIG: ["openConfig"]
        case YEN_ACTION_UNDO: ["undo"]
        case YEN_ACTION_REDO: ["redo"]
        case YEN_ACTION_SET_WINDOW_THEME:
            switch action.action.set_window_theme {
            case YEN_ACTION_WINDOW_THEME_DARK: ["setWindowTheme(dark)"]
            case YEN_ACTION_WINDOW_THEME_LIGHT: ["setWindowTheme(light)"]
            case YEN_ACTION_WINDOW_THEME_SYSTEM: ["setWindowTheme(system)"]
            default: ["setWindowTheme(config)"]
            }
        // Only GTK has it.
        case YEN_ACTION_SHOW_GTK_INSPECTOR: []
        default: ["action \(action.tag.rawValue)"]
        }
    }
}

/// Keys that no pane takes: YEN's own answer beside the engine's, for each key of a Mac keyboard.
@MainActor
struct AppKeysTests {

    private static let modifiers: [CGEventFlags] = (0..<32).map { bits in
        [CGEventFlags.maskShift, .maskControl, .maskAlternate, .maskCommand, .maskAlphaShift].enumerated()
            .reduce(into: []) { if bits >> $1.offset & 1 == 1 { $0.insert($1.element) } }
    }

    /// The keys with the characters of the current keyboard layout, as macOS sends them.
    private static func keys() throws -> [NSEvent] {
        try (CGKeyCode(0)..<128).flatMap { code in
            try modifiers.map { flags in
                let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
                key.flags = flags
                return try #require(NSEvent(cgEvent: key))
            }
        }
    }

    private func file(_ lines: String) throws -> String {
        let path = NSTemporaryDirectory() + "keys-\(UUID().uuidString).yen"
        let text = lines.split(separator: "\n").map { $0.contains(" = ") ? "\($0)\n" : "keybind = \($0)\n" }.joined()
        try Data(text.utf8).write(to: URL(fileURLWithPath: path))
        return path
    }

    /// The keys that the engine takes, and those for which YEN does anything else.
    private func compare(_ lines: String, own ownLines: String? = nil) throws -> (taken: Int, differences: [String]) {
        let path = try file(lines), ownPath = try ownLines.map(file) ?? path
        defer { [path, ownPath].forEach { unlink($0) } }
        let engine = try EngineApp(path)
        let settings = HostSettings.load(fallbacks: .none, resources: nil, bundleIdentifier: nil,
                                         environment: ["YEN_CONFIG_PATH": ownPath, "HOME": NSHomeDirectory()])
        var taken = 0, differences: [String] = []
        if yen_app_has_global_keybinds(engine.app) != settings.hasGlobalBindings(.light) { differences.append("global") }
        for event in try Self.keys() {
            for bindingsOnly in [true, false] {
                let key = YEN.Input.RawKey(event, action: .press, text: bindingsOnly ? event.characters : nil)
                for isActive in [true, false] {
                    let expected = engine.work(for: event, bindingsOnly: bindingsOnly, appIsActive: isActive)
                    let work = settings.work(for: key.host, appIsActive: isActive, .light)?.compactMap { action -> String? in
                        if case .everyPane = action { nil } else { "\(action)" }
                    }
                    if expected != nil { taken += 1 }
                    if expected != work {
                        differences.append("\(event.keyCode) \(event.modifierFlags.rawValue) \(bindingsOnly) \(isActive): "
                            + "engine \(expected?.description ?? "-"), YEN \(work?.description ?? "-")")
                    }
                }
            }
        }
        return (taken, differences)
    }

    @Test(arguments: [
        // The defaults.
        "",
        "super+key_j=new_window\nctrl+shift+f5=toggle_visibility\nalt+arrow_up=toggle_quick_terminal",
        "global:super+key_j=new_window\nglobal:ctrl+shift+f5=reset\nglobal:alt+space=toggle_quick_terminal",
        "super+j=open_config\nshift+a=check_for_updates\nsuper+/=reload_config\nctrl+[=close_all_windows",
        "all:super+j=new_window\nall:super+k=reset\nunconsumed:super+y=undo\nperformable:super+u=redo",
        "super+j=set_window_theme:dark\nsuper+k=set_window_theme:light\nsuper+y=set_window_theme:system\nsuper+u=set_window_theme:config",
        "super+j=undo\nchain=redo\nsuper+k=new_window\nchain=reset\nglobal:super+y=reset\nchain=quit",
        "super+j>super+k=new_window\nsuper+y=ignore\nsuper+u=show_gtk_inspector\nsuper+n=unbind",
        "clear\ncatch_all=new_window",
        "clear\nsuper+catch_all=undo\nsuper+j=redo",
        "clear\nsuper+key_j=undo\nsuper+j=redo",
        "clear\nmenu/super+j=undo\nsuper+j=redo\nsuper+k=activate_key_table:menu",
        "key-remap = ctrl=super\nsuper+j=undo\nctrl+k=redo",
        "clear",
    ]) func theAppDoesTheWorkOfEachKeyAsTheEngineDoes(_ lines: String) throws {
        let (taken, differences) = try compare(lines)
        #expect((taken == 0) == (lines == "clear"))
        #expect(differences.isEmpty, "\(differences.count): \(differences.prefix(8))")
    }

    /// The control of the comparison: one key with other work, for another app, or without a binding.
    @Test(arguments: ["super+key_j=redo", "global:super+key_j=undo", "super+key_j=undo\nchain=redo", "super+key_k=undo"])
    func theComparisonFindsOneKeyThatDiffers(_ own: String) throws {
        #expect(try compare("clear\nsuper+key_j=undo", own: "clear\n\(own)").differences.isEmpty == false)
    }
}
#endif
