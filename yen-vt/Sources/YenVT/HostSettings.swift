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
        var optionAsAlt = OptionAsAlt.none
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

    static func load(_ roots: ConfigurationRoots, themes: ConfigurationTheme.Paths, font: Data,
                     host: ConfigurationValues.Host) -> HostSettings {
        HostSettings(font: font)
    }

    func resolved(_ scheme: ColorScheme) -> Resolved { scheme == .dark ? dark : light }
}
