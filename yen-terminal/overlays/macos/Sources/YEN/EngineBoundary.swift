import AppKit
#if !YEN_WITHOUT_ENGINE
import YENKit
#endif
#if YEN_VT_DEBUG
import YenVT
#endif

extension YEN {
    static func initialize(count: Int, arguments: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Bool {
        #if YEN_VT_DEBUG
        Config.commandLine = (1..<max(1, count)).compactMap { arguments[$0].map { Array(Data(bytes: $0, count: strlen($0))) } }
        #endif
        #if YEN_WITHOUT_ENGINE
        ProcessStart.run()
        return true
        #else
        #if YEN_VT_DEBUG
        ProcessStart.keepFileLimit()
        #endif
        return yen_init(UInt(count), arguments) == YEN_SUCCESS
        #endif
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
        #if !YEN_WITHOUT_ENGINE
        yen_cli_try_action()
        #endif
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
            #if YEN_WITHOUT_ENGINE
            return openDirect(config, in: view)
            #else
            #if YEN_VT_DEBUG
            if DirectSurface.isEnabled { return openDirect(config, in: view) }
            #endif
            guard let app = app.startEngine() else { return nil }
            return config.withCValue(view: view) { yen_surface_new(app, &$0) }.map(EngineSurface.init(cSurface:))
            #endif
        }

        #if YEN_VT_DEBUG
        @MainActor private func openDirect(_ config: SurfaceConfiguration, in view: SurfaceView) -> (any Surface)? {
            do { return try DirectSurface(config, in: view) } catch {
                logger.error("A direct pane could not be made: \(error, privacy: .public)")
                return nil
            }
        }
        #endif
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
        #if !YEN_WITHOUT_ENGINE
        if let app {
            yen_app_set_color_scheme(app, dark ? YEN_COLOR_SCHEME_DARK : YEN_COLOR_SCHEME_LIGHT)
            return
        }
        #endif
        #if YEN_DIRECT_PANES
        if dark != (config.scheme == .dark) { reloadConfig(soft: true) }
        #endif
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
