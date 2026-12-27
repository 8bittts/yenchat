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
        var windowResizeAllowed = false
        var notifications = true
        /// A command that ends within this time shows its message and waits for a key.
        var abnormalExit = Duration.milliseconds(250)
        var bindings = ConfigurationBindings(ConfigurationFile())
        var input = InputSettings()
    }

    let light, dark: Resolved

    init(light: Resolved, dark: Resolved) {
        self.light = light
        self.dark = dark
    }

    /// The engine's defaults with one regular face.
    public init(font: Data, points: CGFloat = 13, fallbacks: FallbackFonts) {
        var face = Face(data: font, points: points)
        face.settings.styles.fallbacks = fallbacks
        let resolved = Resolved(face: face)
        self.init(light: resolved, dark: resolved)
    }

    func resolved(_ scheme: ColorScheme) -> Resolved { scheme == .dark ? dark : light }
}
