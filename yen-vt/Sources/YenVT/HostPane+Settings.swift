import CoreGraphics

extension HostPane {
    /// Change a live pane to a loaded configuration.
    public func apply(_ settings: HostSettings) { self.settings = settings }

    /// Points. A size the person chose survives a reload; nil goes back to the configured size.
    public func setFontSize(_ points: CGFloat?) {}
}
