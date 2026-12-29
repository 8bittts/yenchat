import AppKit

/// One resolved configuration. The app reads it once per load and hands the same value to every pane.
public struct HostSettings: Sendable {
    struct Face: Sendable {
        var data: Data
        var points: CGFloat
        var settings = PhysicalPaneSettings()
    }

    /// Settings of one appearance; a theme can change any of them.
    struct Resolved: Sendable {
        var face: Face
        var theme: PaneTheme?
        var option = OptionAsAltSetting(.none)
        var padding = NSEdgeInsets(top: 2, left: 2, bottom: 2, right: 2)
        var scrollback = ScrollbackLimits.reference
        var cursorBlink: Bool?
        var waitAfterCommand = false
        var windowResizeAllowed = false
        var notifications = true
        /// A command that ends within this time shows its message and waits for a key.
        var abnormalExit = Duration.milliseconds(250)
        var bindings = ConfigurationBindings(ConfigurationFile())
        var shortcuts: [String: HostTrigger] = [:]
        var input = InputSettings()
        var paint = PaintSettings()
        /// Every other setting.
        var values = ConfigurationValues()
        var errors: [String] = []

        /// With no setting, the current keyboard layout decides.
        @MainActor var optionAsAlt: OptionAsAlt {
            get { option.resolved(layoutID: OptionAsAltSetting.currentLayoutID) }
            set { option = OptionAsAltSetting(newValue) }
        }
    }

    let light, dark: Resolved
    let files = PaneFiles()

    init(light: Resolved, dark: Resolved) {
        self.light = light
        self.dark = dark
    }

    /// The engine's defaults with one regular face.
    public init(font: Data, points: CGFloat = 13, fallbacks: FallbackFonts) {
        var values = ConfigurationValues()
        // A file's settings get the system's double-click time here.
        values.clickRepeatInterval = 500
        var resolved = Resolved(ConfigurationFile(), values: values, fallbacks: fallbacks)
        (resolved.face.data, resolved.face.points) = (font, points)
        resolved.face.settings.styles.chosen = nil
        self.init(light: resolved, dark: resolved)
    }

    /// Read the files once and resolve them for both appearances.
    static func load(_ roots: ConfigurationRoots, arguments: [[UInt8]] = [], themes: ConfigurationTheme.Paths,
                     fallbacks: FallbackFonts, host: ConfigurationValues.Host) -> HostSettings {
        let files = roots.read(arguments: arguments)
        func resolved(_ appearance: ConfigurationTheme.Appearance) -> Resolved {
            let theme = files.resolvingTheme(appearance, paths: themes)
            let resolution = theme.values(for: host)
            var settings = Resolved(theme.file, values: resolution.values, fallbacks: fallbacks)
            settings.errors = CLIConfiguration(files, theme, resolution).errors.map {
                String(decoding: Shown.bytes($0), as: UTF8.self)
            }
            return settings
        }
        return HostSettings(light: resolved(.light), dark: resolved(.dark))
    }

    /// The configuration of this process. `resources` is the bundle's `Resources` folder, and `arguments`
    /// are the words of the command line after the name of the program.
    @MainActor
    public static func load(arguments: [[UInt8]], fallbacks: FallbackFonts, resources: String?, bundleIdentifier: String?,
                            environment: [String: String] = ProcessInfo.processInfo.environment,
                            channel: ConfigurationValues.ReleaseChannel = .stable) -> HostSettings {
        let roots = roots(bundleIdentifier, resources: resources, environment)
        return load(roots, arguments: arguments, themes: roots.themes, fallbacks: fallbacks,
                    host: .current(environment: environment, channel: channel))
    }

    /// The file that Open Config opens, or an empty string for one that cannot be read.
    /// The file exists afterwards, unless the environment names it.
    public static func fileToOpen(bundleIdentifier: String?, environment: [String: String]) -> String {
        roots(bundleIdentifier, resources: nil, environment).fileToOpen()
    }

    private static func roots(_ bundleIdentifier: String?, resources: String?,
                              _ environment: [String: String]) -> ConfigurationRoots {
        ConfigurationRoots(
            environment: environment, homeDirectory: FileManager.default.homeDirectoryForCurrentUser.path,
            applicationSupportDirectory: URL.applicationSupportDirectory.path(percentEncoded: false),
            bundleIdentifier: bundleIdentifier, resourcesDirectory: resources.map { $0 + "/yen" })
    }

    /// What is wrong in the files, in the engine's words and order.
    public func errors(_ scheme: ColorScheme) -> [String] { resolved(scheme).errors }

    /// The settings that the app itself reads.
    public func values(_ scheme: ColorScheme) -> ConfigurationValues { resolved(scheme).values }
    public func background(_ scheme: ColorScheme) -> RGBColor {
        resolved(scheme).theme?.background ?? ConfigurationColors().background
    }

    func resolved(_ scheme: ColorScheme) -> Resolved { scheme == .dark ? dark : light }
}

extension HostSettings.Resolved {
    init(_ file: ConfigurationFile, values: ConfigurationValues, fallbacks: FallbackFonts) {
        var settings = PhysicalPaneSettings(configuration: file, values: values), chosen = file.fonts.installed(file.fontVariations)
        // A damaged bundle has no font of its own.
        if fallbacks.data == nil, chosen[.regular]?.isEmpty != false,
           let system = CTFontCreateUIFontForLanguage(.userFixedPitch, 12, nil) { chosen[.regular] = [.init(font: system)] }
        settings.styles.chosen = chosen
        settings.styles.fallbacks = fallbacks
        // src/Surface.zig updateConfig limits the size.
        self.init(face: .init(data: fallbacks.data ?? Data(), points: CGFloat(min(255, max(1, values.fontSize))),
                              settings: settings))
        var theme = file.colors.paneTheme
        if values.paletteGenerate { theme.generation = values.paletteHarmonious ? .harmonious : .darkToLight }
        self.theme = theme
        option = file.optionAsAlt
        padding = NSEdgeInsets(top: CGFloat(values.windowPaddingY.topLeft), left: CGFloat(values.windowPaddingX.topLeft),
                               bottom: CGFloat(values.windowPaddingY.bottomRight),
                               right: CGFloat(values.windowPaddingX.bottomRight))
        func limit(_ limit: ConfigurationValues.Limit) -> Int? { limit.value.map(Int.init(clamping:)) }
        scrollback = ScrollbackLimits(maxBytes: limit(values.scrollbackLimitBytes) ?? .max,
                                      maxLines: limit(values.scrollbackLimitLines))
        cursorBlink = values.cursorStyleBlink
        waitAfterCommand = values.waitAfterCommand
        abnormalExit = .milliseconds(values.abnormalCommandExitRuntime)
        windowResizeAllowed = values.vtWindowResizeAllowed
        notifications = values.desktopNotifications
        bindings = ConfigurationBindings(file)
        shortcuts = BindingMap(bindings.root).hostShortcuts
        input = InputSettings(values)
        paint = PaintSettings(values)
        self.values = values
    }
}

private extension PaintSettings {
    init(_ values: ConfigurationValues) {
        self.init(bold: values.boldColor.map(Bold.init), faintOpacity: values.faintOpacity,
                  minimumContrast: values.minimumContrast, cursorOpacity: values.cursorOpacity,
                  search: SearchColors(
                    match: .init(foreground: values.searchForeground, background: values.searchBackground),
                    selected: .init(foreground: values.searchSelectedForeground, background: values.searchSelectedBackground)),
                  padding: Padding(values.windowPaddingColor), backgroundOpacity: values.backgroundOpacity,
                  glass: values.backgroundBlur == .glassRegular || values.backgroundBlur == .glassClear,
                  translucentCells: values.backgroundOpacityCells, displayP3: values.windowColorspace == .displayP3,
                  blending: Blending(values.alphaBlending))
    }
}

private extension PaintSettings.Bold {
    init(_ value: ConfigurationValues.BoldColor) {
        self = switch value {
        case .color(let color): .color(color)
        case .bright: .bright
        }
    }
}

private extension PaintSettings.Padding {
    init(_ value: ConfigurationValues.WindowPaddingColor) {
        self = switch value {
        case .background: .background
        case .extend: .extend
        case .extendAlways: .extendAlways
        }
    }
}

private extension PaintSettings.Blending {
    init(_ value: ConfigurationValues.AlphaBlending) {
        self = switch value {
        case .native: .native
        case .linear: .linear
        case .linearCorrected: .corrected
        }
    }
}

private extension InputSettings {
    init(_ values: ConfigurationValues) {
        self.init(clearsSelectionOnTyping: values.selectionClearOnTyping,
                  scrollsToBottomOnKeystroke: values.scrollToBottom.contains(.keystroke),
                  protectsPaste: values.clipboardPasteProtection, trustsBracketedPaste: values.clipboardPasteBracketedSafe,
                  scrollsToBottomOnOutput: values.scrollToBottom.contains(.output), allowsKeyboardLock: values.vtKamAllowed,
                  copiedCodepoints: values.clipboardCodepointMap.items.map(CopiedCodepoints.init),
                  clickIntervalNs: UInt64(values.clickRepeatInterval) * 1_000_000,
                  wordBoundaries: values.selectionWordChars.scalars, reportsMouse: values.mouseReporting,
                  shiftCapture: ShiftCapture(values.mouseShiftCapture),
                  trimsCopiedSpaces: values.clipboardTrimTrailingSpaces,
                  clearsSelectionOnCopy: values.selectionClearOnCopy, copyOnSelect: CopyOnSelect(values.copyOnSelect),
                  rightClick: RightClick(values.rightClickAction), middleClick: MiddleClick(values.middleClickAction),
                  scrollMultiplier: ScrollMultiplier(precise: values.mouseScrollMultiplier.precision,
                                                     discrete: values.mouseScrollMultiplier.discrete),
                  hidesPointerWhileTyping: values.mouseHideWhileTyping, movesCursorOnClick: values.cursorClickToMove,
                  matchesURLs: values.linkUrl, followsHyperlinks: values.linkOsc8,
                  linkPreviews: LinkPreviews(values.linkPreviews))
    }
}

private extension InputSettings.CopiedCodepoints {
    init(_ entry: ConfigurationValues.ClipboardCodepoints.Entry) {
        let text = switch entry.replacement {
        case .codepoint(let scalar): Unicode.Scalar(scalar).map { String($0) } ?? ""
        case .text(let text): String(decoding: text.bytes, as: UTF8.self)
        }
        self.init(range: entry.range, text: text)
    }
}

private extension InputSettings.ShiftCapture {
    /// With `false` and `true` the program decides first (src/Surface.zig mouseShiftCapture).
    init(_ value: ConfigurationValues.MouseShiftCapture) {
        self = switch value {
        case .false: .whenRequested
        case .true: .unlessRefused
        case .always: .always
        case .never: .never
        }
    }
}

private extension InputSettings.CopyOnSelect {
    init(_ value: ConfigurationValues.CopyOnSelect) {
        self = switch value {
        case .none: .none
        case .primary: .primary
        case .clipboard: .clipboard
        case .both: .both
        }
    }
}

private extension InputSettings.RightClick {
    init(_ value: ConfigurationValues.RightClickAction) {
        self = switch value {
        case .ignore: .ignore
        case .paste: .paste
        case .copy: .copy
        case .copyOrPaste: .copyOrPaste
        case .contextMenu: .menu
        }
    }
}

private extension InputSettings.MiddleClick {
    init(_ value: ConfigurationValues.MiddleClickAction) {
        self = switch value {
        case .primaryPaste: .selection
        case .clipboardPaste: .clipboard
        case .ignore: .ignore
        }
    }
}

private extension InputSettings.LinkPreviews {
    init(_ value: ConfigurationValues.LinkPreviews) {
        self = switch value {
        case .false: .none
        case .true: .all
        case .osc8: .hyperlinks
        }
    }
}
