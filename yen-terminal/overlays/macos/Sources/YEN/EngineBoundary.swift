import AppKit
import YENKit
#if YEN_VT_DEBUG
import YenVT
#endif

extension YEN {
    static func initialize(count: Int, arguments: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Bool {
        #if YEN_VT_DEBUG
        Config.commandLine = (1..<max(1, count)).compactMap { arguments[$0].map { Array(Data(bytes: $0, count: strlen($0))) } }
        ProcessStart.keepFileLimit()
        #endif
        return yen_init(UInt(count), arguments) == YEN_SUCCESS
    }

    /// The exit status of a `+action` that YEN answers itself, or nil when the engine must look at the arguments.
    static func answerAction(_ arguments: [UnsafeMutablePointer<CChar>?]) -> Int32? {
        #if YEN_VT_DEBUG
        let names = arguments.dropFirst().compactMap { $0.map { String(cString: $0) } }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        return MainActor.assumeIsolated {
            CLIAction.run(CLISystem(arguments: names, version: version, channel: .stable))
        }
        #else
        return nil
        #endif
    }

    static func runCLIAction() {
        yen_cli_try_action()
    }

    static var usesRuntimeChecks: Bool {
        #if YEN_DIRECT_PANES
        return false
        #else
        let mode = yen_info().build_mode
        return mode == YEN_BUILD_MODE_DEBUG || mode == YEN_BUILD_MODE_RELEASE_SAFE
        #endif
    }

    struct PaneFactory {
        let app: App

        @MainActor func make(_ config: SurfaceConfiguration?, uuid: UUID? = nil) -> SurfaceView {
            SurfaceView(app, baseConfig: config, uuid: uuid)
        }

        /// Start the pane that a view shows. Nil when it could not start.
        @MainActor func open(_ config: SurfaceConfiguration, in view: SurfaceView) -> (any Surface)? {
            #if YEN_VT_DEBUG
            if DirectSurface.isEnabled {
                do { return try DirectSurface(config, in: view) } catch {
                    logger.error("A direct pane could not be made: \(error, privacy: .public)")
                    return nil
                }
            }
            #endif
            guard let app = app.startEngine() else { return nil }
            return config.withCValue(view: view) { yen_surface_new(app, &$0) }.map(EngineSurface.init(cSurface:))
        }
    }
}

extension YEN.App {
    var paneFactory: YEN.PaneFactory? { readiness == .ready ? YEN.PaneFactory(app: self) : nil }

    #if !YEN_TYPED_CONFIG
    var hasGlobalKeybinds: Bool {
        guard let app else { return false }
        return yen_app_has_global_keybinds(app)
    }

    func handleKeyPress(_ event: NSEvent, bindingsOnly: Bool) -> Bool {
        guard let app else { return false }
        var key = event.yenKeyEvent(YEN_ACTION_PRESS)
        guard bindingsOnly else { return yen_app_key(app, key) }
        guard let config = config.config else { return false }
        return (event.characters ?? "").withCString { text in
            key.text = text
            return yen_config_key_is_binding(config, key) && yen_app_key(app, key)
        }
    }
    #endif

    func setDarkMode(_ dark: Bool) {
        #if YEN_DIRECT_PANES
        guard let app else {
            if dark != (config.scheme == .dark) { reloadConfig(soft: true) }
            return
        }
        #else
        guard let app else { return }
        #endif
        yen_app_set_color_scheme(app, dark ? YEN_COLOR_SCHEME_DARK : YEN_COLOR_SCHEME_LIGHT)
    }

    @MainActor func blurBackground(of window: NSWindow) {
        #if YEN_VT_DEBUG
        WindowBlur.set(config.settings.values(config.scheme), on: window)
        #else
        guard let app else { return }
        yen_set_window_background_blur(app, Unmanaged.passUnretained(window).toOpaque())
        #endif
    }
}

enum TabDestination {
    case previous, next, last, number(Int)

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

    func index(count: Int, selected: Int?) -> Int? {
        guard count > 0 else { return nil }
        if case .number(let value) = self { return value > 0 ? min(value, count) - 1 : nil }
        guard let selected, (0..<count).contains(selected) else { return nil }
        switch self {
        case .previous: return selected == 0 ? count - 1 : selected - 1
        case .next: return selected == count - 1 ? 0 : selected + 1
        case .last: return count - 1
        case .number: return nil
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

extension YEN.Config {
    var canApply: Bool { loaded }

    #if !YEN_TYPED_CONFIG
    var backgroundImageOpacity: Double {
        guard let config = self.config else { return 1 }
        var v: Float = 1
        let key = "background-image-opacity"
        _ = yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8)))
        return Double(v)
    }
    #endif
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
