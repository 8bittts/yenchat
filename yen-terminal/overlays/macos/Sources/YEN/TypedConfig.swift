#if YEN_VT_DEBUG
import SwiftUI
import YenVT

extension YEN {
    /// The settings that the app reads, from the typed configuration instead of `yen_config_get`.
    /// Each name and type is the one of the engine getter in `Ghostty.Config.swift`.
    protocol TypedConfig {
        var typed: ConfigurationValues { get }
        /// The theme can set it, so it is not one of the typed values.
        var typedBackground: YenVT.RGBColor { get }
    }
}

extension YEN {
    /// The values for one appearance. The engine's getters answer only for light when a pane loads its own file.
    struct AppearanceValues: TypedConfig {
        let typed: ConfigurationValues
        let typedBackground: YenVT.RGBColor

        init(_ settings: HostSettings, _ scheme: YenVT.ColorScheme) {
            typed = settings.values(scheme)
            typedBackground = settings.background(scheme)
        }
    }
}

extension YEN.SurfaceView.DerivedConfig {
    init(_ config: some YEN.TypedConfig) {
        backgroundColor = config.backgroundColor
        backgroundOpacity = config.backgroundOpacity
        backgroundBlur = config.backgroundBlur
        macosWindowShadow = config.macosWindowShadow
        windowTitleFontFamily = config.windowTitleFontFamily
        windowAppearance = NSAppearance(theme: config.windowTheme, background: config.backgroundColor)
        scrollbar = config.scrollbar
    }
}

#if YEN_TYPED_CONFIG
/// The app reads the typed values once this is on; the engine's getters are then not compiled.
extension YEN.Config: YEN.TypedConfig {
    var typed: ConfigurationValues { settings.values(scheme) }
    var typedBackground: YenVT.RGBColor { settings.background(scheme) }
}
#endif

extension YEN.Config {
    /// The engine's errors, and those that only YEN's own reader has, such as a file above its limit.
    var allErrors: [String] {
        #if YEN_TYPED_CONFIG
        return errors
        #else
        let known = errors
        return known + settings.errors(scheme).filter { error in
            // The engine's text ends at a NUL byte, and has no `file:line:` when it read the lines again for a theme.
            let text = error.prefix { $0 != "\0" }
            return !known.contains { text == $0 || text.hasSuffix(":" + $0) }
        }
        #endif
    }

    /// The Find items also work from the search field, where no pane performs their `performable:` keys.
    /// A focused pane takes such a key before the menu does.
    @MainActor func menuShortcut(for action: String) -> KeyboardShortcut? {
        if let shortcut = keyboardShortcut(for: action) { return shortcut }
        guard ["navigate_search:next", "navigate_search:previous", "end_search"].contains(action) else { return nil }
        guard let shortcut = settings.performableShortcut(for: action, scheme)?.shortcut else { return nil }
        // A file can bind the same key in another way, such as by its place on the keyboard.
        return settings.triggers(besides: action, scheme).contains { $0.shortcut == shortcut } ? nil : shortcut
    }

    /// The words that the engine got after the name of the program. Each load reads them again, as the engine does.
    nonisolated(unsafe) static var commandLine: [[UInt8]] = []

    static func fileToOpen(at path: String?) -> String {
        HostSettings.fileToOpen(bundleIdentifier: Bundle.main.bundleIdentifier, environment: environment(at: path))
    }

    private static func environment(at path: String?) -> [String: String] {
        var environment = ProcessInfo.processInfo.environment
        if let path { environment["YEN_CONFIG_PATH"] = path }
        return environment
    }

    static func typedSettings(at path: String?) -> HostSettings {
        // The app loads its configuration on the main thread.
        return MainActor.assumeIsolated {
            HostSettings.load(arguments: isRunningInXcode() ? [] : commandLine, fallbacks: YEN.DirectSurface.fallbacks ?? .none,
                              resources: Bundle.main.resourcePath, bundleIdentifier: Bundle.main.bundleIdentifier,
                              environment: environment(at: path))
        }
    }
}

extension YEN.TypedConfig {
    /// Both sides use the words of the configuration file.
    private func word<Value: RawRepresentable<String>>(_ value: some RawRepresentable<String>, _ fallback: Value) -> Value {
        Value(rawValue: value.rawValue) ?? fallback
    }

    // MARK: Bell and notifications

    var bellFeatures: YEN.Config.BellFeatures { .init(rawValue: CUnsignedInt(typed.bellFeatures.rawValue)) }
    var bellAudioPath: YEN.ConfigPath? {
        typed.bellAudioPath.flatMap { path in
            path.bytes.isEmpty ? nil : .init(path: String(decoding: path.bytes, as: UTF8.self), optional: path.optional)
        }
    }
    var bellAudioVolume: Float { Float(typed.bellAudioVolume) }
    var notifyOnCommandFinish: YEN.Config.NotifyOnCommandFinish { word(typed.notifyOnCommandFinish, .never) }
    var notifyOnCommandFinishAction: YEN.Config.NotifyOnCommandFinishAction {
        .init(rawValue: CUnsignedInt(typed.notifyOnCommandFinishAction.rawValue))
    }
    var notifyOnCommandFinishAfter: Duration { .milliseconds(typed.notifyOnCommandFinishAfter.milliseconds) }
    var progressStyle: Bool { typed.progressStyle }
    var abnormalCommandExitRuntime: Duration { .milliseconds(typed.abnormalCommandExitRuntime) }

    // MARK: Windows

    var initialWindow: Bool { typed.initialWindow }
    var shouldQuitAfterLastWindowClosed: Bool { typed.quitAfterLastWindowClosed }
    var title: String? { typed.title?.string }
    var windowSaveState: String { typed.windowSaveState.rawValue }
    var windowPositionX: Int16? { typed.windowPositionX }
    var windowPositionY: Int16? { typed.windowPositionY }
    var windowNewTabPosition: String { typed.windowNewTabPosition.rawValue }
    var windowDecorations: Bool { typed.windowDecoration != .none }
    var windowTheme: String? { typed.windowTheme.rawValue }
    var windowStepResize: Bool { typed.windowStepResize }
    var windowTitleFontFamily: String? { typed.windowTitleFontFamily?.string }
    var windowCloseTabFocus: YEN.Config.WindowCloseTabFocus { word(typed.windowCloseTabFocus, .right) }
    var maximize: Bool { typed.maximize }
    var windowFullscreen: FullscreenMode? {
        switch typed.fullscreen {
        case .false: nil
        case .true: .native
        case .nonNative: .nonNative
        case .nonNativeVisibleMenu: .nonNativeVisibleMenu
        case .nonNativePaddedNotch: .nonNativePaddedNotch
        }
    }
    var windowFullscreenMode: FullscreenMode {
        switch typed.macosNonNativeFullscreen {
        case .false: .native
        case .true: .nonNative
        case .visibleMenu: .nonNativeVisibleMenu
        case .paddedNotch: .nonNativePaddedNotch
        }
    }
    var macosWindowButtons: YEN.MacOSWindowButtons { word(typed.macosWindowButtons, .visible) }
    var macosWindowShadow: Bool { typed.macosWindowShadow }
    var macosTitlebarStyle: YEN.Config.MacOSTitlebarStyle { word(typed.macosTitlebarStyle, .transparent) }
    var macosTitlebarProxyIcon: YEN.MacOSTitlebarProxyIcon { word(typed.macosTitlebarProxyIcon, .visible) }

    // MARK: Colors

    var backgroundColor: Color { Color(typedBackground) }
    var backgroundOpacity: Double { typed.backgroundOpacity }
    var backgroundBlur: YEN.Config.BackgroundBlur { .init(fromCValue: typed.backgroundBlur.radius) }
    var backgroundImageOpacity: Double { Double(typed.backgroundImageOpacity) }

    // MARK: Splits

    var splitPreserveZoom: YEN.Config.SplitPreserveZoom {
        .init(rawValue: CUnsignedInt(typed.splitPreserveZoom.rawValue))
    }
    var unfocusedSplitOpacity: Double { 1 - typed.unfocusedSplitOpacity }
    var unfocusedSplitFill: Color { Color(typed.unfocusedSplitFill ?? typedBackground) }
    var splitDividerColor: Color {
        if let color = typed.splitDividerColor { return Color(color) }
        let background = NSColor(backgroundColor)
        return Color(background.darken(by: background.isLightColor ? 0.08 : 0.4))
    }
    var dragHandle: YEN.Config.DragHandle { word(typed.dragHandle, .auto) }
    var focusFollowsMouse: Bool { typed.focusFollowsMouse }
    var scrollbar: YEN.Config.Scrollbar { word(typed.scrollbar, .system) }
    var resizeOverlay: YEN.Config.ResizeOverlay { word(typed.resizeOverlay, .after_first) }
    var resizeOverlayPosition: YEN.Config.ResizeOverlayPosition { word(typed.resizeOverlayPosition, .center) }
    var resizeOverlayDuration: UInt { UInt(typed.resizeOverlayDuration.milliseconds) }

    // MARK: Quick Terminal

    var quickTerminalPosition: QuickTerminalPosition { word(typed.quickTerminalPosition, .top) }
    var quickTerminalScreen: QuickTerminalScreen { .init(fromYENConfig: typed.quickTerminalScreen.rawValue) ?? .main }
    var quickTerminalAnimationDuration: Double { typed.quickTerminalAnimationDuration }
    var quickTerminalAutoHide: Bool { typed.quickTerminalAutohide }
    var quickTerminalSpaceBehavior: QuickTerminalSpaceBehavior {
        .init(fromYENConfig: typed.quickTerminalSpaceBehavior.rawValue) ?? .move
    }
    var quickTerminalSize: QuickTerminalSize {
        func size(_ size: ConfigurationValues.QuickTerminalSize.Size) -> QuickTerminalSize.Size {
            switch size {
            case .percentage(let share): .percentage(share)
            case .pixels(let pixels): .pixels(pixels)
            }
        }
        let sizes = typed.quickTerminalSize
        return QuickTerminalSize(primary: sizes.primary.map(size), secondary: sizes.secondary.map(size))
    }

    // MARK: App

    var undoTimeout: Duration { .milliseconds(typed.undoTimeout.milliseconds) }
    var autoUpdate: YEN.Config.AutoUpdate? { typed.autoUpdate.flatMap { .init(rawValue: $0.rawValue) } }
    var autoUpdateChannel: YEN.AutoUpdateChannel { typed.autoUpdateChannel.map { word($0, .stable) } ?? .stable }
    var autoSecureInput: Bool { typed.macosAutoSecureInput }
    var secureInputIndication: Bool { typed.macosSecureInputIndication }
    var macosAppleScript: Bool { typed.macosApplescript }
    var macosShortcuts: YEN.Config.MacShortcuts { word(typed.macosShortcuts, .ask) }
    var macosHidden: YEN.Config.MacHidden { word(typed.macosHidden, .never) }
    var macosDockDropBehavior: YEN.Config.MacDockDropBehavior { word(typed.macosDockDropBehavior, .new_tab) }
    var macosIcon: YEN.MacOSIcon { word(typed.macosIcon, .official) }
    var macosCustomIcon: String {
        NSString(string: typed.macosCustomIcon?.string ?? "~/.config/yen/YEN.icns").expandingTildeInPath
    }
    var macosIconFrame: YEN.MacOSIconFrame { word(typed.macosIconFrame, .aluminum) }
    var macosIconGhostColor: NSColor? { typed.macosIconGhostColor.map(NSColor.init) }
    var macosIconScreenColor: [NSColor]? { typed.macosIconScreenColor.flatMap { $0.colors.isEmpty ? nil : $0.colors.map(NSColor.init) } }
    var commandPaletteEntries: [YEN.Command] { typed.commandPaletteEntry.items.map(YEN.Command.init) }
}

private extension YEN.Command {
    init(_ command: ConfigurationValues.PaletteCommand) {
        title = command.title.string
        description = command.description.string
        action = command.action.string
        actionKey = String(action.prefix { $0 != ":" })
    }
}

private extension NSColor {
    convenience init(_ color: YenVT.RGBColor) {
        self.init(red: Double(color.red) / 255, green: Double(color.green) / 255, blue: Double(color.blue) / 255, alpha: 1)
    }
}

private extension Color {
    init(_ color: YenVT.RGBColor) {
        self.init(red: Double(color.red) / 255, green: Double(color.green) / 255, blue: Double(color.blue) / 255)
    }
}
#endif
