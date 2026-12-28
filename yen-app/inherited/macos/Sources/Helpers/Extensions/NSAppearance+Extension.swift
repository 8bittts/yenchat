import SwiftUI

extension NSAppearance {
    /// Returns true if the appearance is some kind of dark.
    var isDark: Bool {
        return name.rawValue.lowercased().contains("dark")
    }

    /// Initialize a desired NSAppearance for the YEN configuration.
    convenience init?(yenConfig config: YEN.Config) {
        self.init(theme: config.windowTheme, background: config.backgroundColor)
    }

    convenience init?(theme: String?, background: Color) {
        guard let theme else { return nil }
        switch theme {
        case "dark":
            self.init(named: .darkAqua)

        case "light":
            self.init(named: .aqua)

        case "auto":
            let color = NSColor(background)
            if color.isLightColor {
                self.init(named: .aqua)
            } else {
                self.init(named: .darkAqua)
            }

        default:
            return nil
        }
    }
}
