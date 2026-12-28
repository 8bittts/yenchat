import CoreGraphics
import GhosttyVt

extension HostPane {
    /// Change a live pane to a loaded configuration (src/Surface.zig updateConfig).
    /// As in the engine, the command, the working directory and the scrollback limits count only for a new pane.
    public func apply(_ settings: HostSettings) {
        self.settings = settings
        applySettings()
    }

    public func setScheme(_ scheme: ColorScheme, settings: HostSettings? = nil) {
        guard scheme != self.scheme else { return }
        self.scheme = scheme
        if let settings { self.settings = settings }
        applySettings()
    }

    /// Points. A size the person chose survives a reload; nil goes back to the configured size.
    public func setFontSize(_ points: CGFloat?) {
        chosenSize = points.map { min(255, max(1, $0)) }
        launchSize = nil
        applyFont()
    }

    /// The size a new pane inherits.
    public var fontSize: CGFloat? { points }
    var points: CGFloat { chosenSize ?? launchSize ?? settings.resolved(scheme).face.points }

    /// The view size, in points, that shows the configured rows and columns; nil without both settings.
    /// Unlike src/Surface.zig recomputeInitialSize, it adds the padding in points, so the grid is exact at 2x.
    public var configuredSize: CGSize? {
        let resolved = settings.resolved(scheme)
        let (columns, rows) = (resolved.values.windowWidth, resolved.values.windowHeight)
        guard columns > 0, rows > 0,
              let font = try? resolved.face.settings.measure(data: resolved.face.data, points: points, scale: scale)
        else { return nil }
        let padding = resolved.padding
        return CGSize(
            width: (CGFloat(columns) * CGFloat(font.width) / CGFloat(scale)).rounded(.up) + padding.left + padding.right,
            height: (CGFloat(rows) * CGFloat(font.height) / CGFloat(scale)).rounded(.up) + padding.top + padding.bottom)
    }

    /// Without a setting for the Option key, the layout decides.
    func keyboardLayoutChanged() { pane?.optionAsAlt = settings.resolved(scheme).optionAsAlt }

    private func applySettings() {
        // The size a pane starts with is not the person's choice (src/apprt/embedded.zig Surface.init).
        launchSize = nil
        let resolved = settings.resolved(scheme)
        applyFont()
        if let pane {
            attempt { try pane.apply(resolved, scheme: scheme) }
        }
        if let content {
            // The files load on their own, so the picture stays until `applyEffects` has the next one.
            var paint = resolved.paint
            paint.picture = content.paint.picture
            content.paint = paint
        }
        applyInput(resolved)
        applyEffects()
        sendConfiguredTitle()
    }

    private func applyFont() {
        let resolved = settings.resolved(scheme)
        attempt {
            try content?.apply(data: resolved.face.data, points: points, settings: resolved.face.settings,
                               insets: resolved.padding, balance: resolved.values.windowPaddingBalance)
        }
    }

    func sendConfiguredTitle() {
        guard let title = settings.resolved(scheme).values.title?.string else { return }
        shownTitle = title
        delegate?.paneSent(.title(title))
    }
}

private extension Pane {
    func apply(_ settings: HostSettings.Resolved, scheme: ColorScheme) throws {
        try core.perform { _ in
            try core.applyCursorStyle(settings.values.cursorStyle)
            try core.applyCursorBlink(settings.cursorBlink)
            // YEN's engine takes the cursor back from the program here. The library has only the sequence for it.
            core.atGround { [weak core] in core?.write(Array("\u{1B}[0 q".utf8)) }
            try core.applyTheme(settings.theme)
            try core.applyImageStorageLimit(UInt64(settings.values.imageStorageLimit))
            try effects.apply(ProgramSettings(settings.values), to: core)
            effects.colorScheme = scheme
            effects.enquiryReply = ReplyBytes(settings.values.enquiryResponse.string)
            // A program that asked for reports learns that its colors can have changed.
            if try mode(2031) { reply(try schemeReport(scheme)) }
        }
        display.request()
    }

    private func schemeReport(_ scheme: ColorScheme) throws -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: 32)
        var count = 0
        try vt(ghostty_color_scheme_report_encode(scheme == .dark ? GHOSTTY_COLOR_SCHEME_DARK : GHOSTTY_COLOR_SCHEME_LIGHT,
                                                  &bytes, bytes.count, &count), "color_scheme_report_encode")
        return Array(bytes.prefix(count))
    }
}
