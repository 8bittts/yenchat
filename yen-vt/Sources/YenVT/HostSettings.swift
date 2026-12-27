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
        /// A command that ends within this time shows its message and waits for a key.
        var abnormalExit = Duration.milliseconds(250)
        var bindings = ConfigurationBindings(ConfigurationFile())
        var paint = PanePaint()
        /// Every other setting.
        var values = ConfigurationValues()

        /// With no setting, the current keyboard layout decides.
        @MainActor var optionAsAlt: OptionAsAlt {
            get { option.resolved(layoutID: OptionAsAltSetting.currentLayoutID) }
            set { option = OptionAsAltSetting(newValue) }
        }
    }

    let light, dark: Resolved

    init(light: Resolved, dark: Resolved) {
        self.light = light
        self.dark = dark
    }

    /// The engine's defaults with one regular face.
    public init(font: Data, points: CGFloat = 13) {
        let resolved = Resolved(face: Face(data: font, points: points))
        self.init(light: resolved, dark: resolved)
    }

    /// Read the files once and resolve them for both appearances.
    /// Font names are not resolved yet, so every pane uses `font`.
    static func load(_ roots: ConfigurationRoots, themes: ConfigurationTheme.Paths, font: Data,
                     host: ConfigurationValues.Host) -> HostSettings {
        let files = roots.read()
        func resolved(_ appearance: ConfigurationTheme.Appearance) -> Resolved {
            let theme = files.resolvingTheme(appearance, paths: themes)
            // The engine compares the names after it expands `~/` (Config.zig finalize).
            func name(_ name: [UInt8]) -> [UInt8] {
                name.starts(with: "~/".utf8) ? host.home + name.dropFirst() : name
            }
            let differ = theme.reference.map { name($0.light) != name($0.dark) } ?? false
            return Resolved(theme.file, values: ConfigurationValues.resolve(theme.file, themesDiffer: differ, host: host).values,
                            font: font)
        }
        return HostSettings(light: resolved(.light), dark: resolved(.dark))
    }

    /// The configuration of this process. `resources` is the bundle's `Resources` folder.
    @MainActor
    public static func load(font: Data, resources: String?, bundleIdentifier: String?,
                            environment: [String: String] = ProcessInfo.processInfo.environment,
                            channel: ConfigurationValues.ReleaseChannel = .stable) -> HostSettings {
        let account = FileManager.default.homeDirectoryForCurrentUser.path
        let home = environment["HOME"] ?? account
        let xdg = environment["XDG_CONFIG_HOME"] ?? ""
        let roots = ConfigurationRoots(
            environment: environment, homeDirectory: account,
            applicationSupportDirectory: URL.applicationSupportDirectory.path(percentEncoded: false),
            bundleIdentifier: bundleIdentifier)
        // src/config/theme.zig Location.dir
        let themes = ConfigurationTheme.Paths(user: (xdg.isEmpty ? home + "/.config" : xdg) + "/yen/themes",
                                              bundled: resources.map { $0 + "/yen/themes" }, home: home)
        return load(roots, themes: themes, font: font, host: .current(environment: environment, channel: channel))
    }

    /// The settings that the app itself reads.
    public func values(_ scheme: ColorScheme) -> ConfigurationValues { resolved(scheme).values }
    public func background(_ scheme: ColorScheme) -> RGBColor {
        resolved(scheme).theme?.background ?? ConfigurationColors().background
    }

    func resolved(_ scheme: ColorScheme) -> Resolved { scheme == .dark ? dark : light }
}

private extension HostSettings.Resolved {
    init(_ file: ConfigurationFile, values: ConfigurationValues, font: Data) {
        // src/Surface.zig updateConfig limits the size.
        self.init(face: .init(data: font, points: CGFloat(min(255, max(1, values.fontSize))),
                              settings: PhysicalPaneSettings(configuration: file)))
        let colors = file.colors
        var theme = colors.paneTheme
        if values.paletteGenerate { theme.generation = values.paletteHarmonious ? .harmonious : .darkToLight }
        self.theme = theme
        paint = PanePaint(cursorColor: colors.cursorColor, cursorText: colors.cursorText,
                          selectionForeground: colors.selectionForeground,
                          selectionBackground: colors.selectionBackground)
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
        bindings = ConfigurationBindings(file)
        self.values = values
    }
}
