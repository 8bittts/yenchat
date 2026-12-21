#if os(macOS)
import AppKit
import SwiftUI

extension Color {
    /// YEN brand orange — canonical value #ff5100 = rgb(255,81,0) = hsl(19 100% 50%).
    /// Must match `--brand` in `app/globals.css` (19 100% 50%).
    /// It marks the brand only; a selected, focused, active or drop-target state
    /// uses `selectionAccent` (`_docs/02-design-system.md` → Native accent).
    static let yenBrand = Color(red: 1.0, green: 81.0 / 255.0, blue: 0.0)

    /// The Dictation pill's brand accent.
    static var overlayAccent: Color { .yenBrand }

    /// The Mac's system accent, for every selected, focused, active or
    /// drop-target state YEN draws. SwiftUI resolves it when it draws, so a new
    /// choice in System Settings applies without a relaunch. With the Multicolor
    /// choice it is the app's `AccentColor` asset, the brand orange.
    static var selectionAccent: Color { .accentColor }

    /// The system accent for text and the selected row's outline (`NSColor.selectionAccentText`).
    static var selectionAccentText: Color { Color(nsColor: .selectionAccentText) }
}

extension NSColor {
    /// `Color.selectionAccent` for AppKit views. AppKit resolves this system
    /// color when it draws.
    static var selectionAccent: NSColor { .controlAccentColor }

    /// The system accent, moved toward black on a light window background or
    /// toward white on a dark one until it keeps the text ratio against it.
    static let selectionAccentText = NSColor(name: nil) { appearance in
        YENAccentContrast.resolved(in: appearance) {
            YENAccentContrast.readable(.selectionAccent, on: .windowBackgroundColor)
        }
    }

    /// The system accent, moved toward black until white label text on it keeps
    /// the text ratio. AppKit draws white text on it.
    static let selectionAccentFill = NSColor(name: nil) { appearance in
        YENAccentContrast.resolved(in: appearance) {
            YENAccentContrast.readable(.selectionAccent, on: .white)
        }
    }
}

/// WCAG 2 contrast for colors drawn over the system accent.
enum YENAccentContrast {
    /// Body text, as `_docs/09-quality.md` asks.
    static let minimumTextRatio = 4.5

    /// The ratio of the lighter color's relative luminance to the darker one's,
    /// each plus 0.05, from 1 to 21.
    static func ratio(_ first: NSColor, _ second: NSColor) -> Double {
        let lighter = max(luminance(first), luminance(second))
        let darker = min(luminance(first), luminance(second))
        return (lighter + 0.05) / (darker + 0.05)
    }

    /// `color`, mixed toward black or white (whichever contrasts more with
    /// `background`) in 1% steps until it reaches `minimum` against
    /// `background`. A color that already reaches it comes back unchanged.
    static func readable(
        _ color: NSColor,
        on background: NSColor,
        minimum: Double = minimumTextRatio
    ) -> NSColor {
        guard let source = color.usingColorSpace(.sRGB) else { return color }
        let black = NSColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)
        let white = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
        let target = ratio(black, background) >= ratio(white, background) ? black : white
        for step in 0...100 {
            let fraction = CGFloat(step) / 100
            let mixed = NSColor(
                srgbRed: source.redComponent + (target.redComponent - source.redComponent) * fraction,
                green: source.greenComponent + (target.greenComponent - source.greenComponent) * fraction,
                blue: source.blueComponent + (target.blueComponent - source.blueComponent) * fraction,
                alpha: source.alphaComponent
            )
            if ratio(mixed, background) >= minimum { return step == 0 ? color : mixed }
        }
        return target
    }

    /// Runs `body` with `appearance` current, so the system colors it reads
    /// resolve for that appearance.
    static func resolved(in appearance: NSAppearance, _ body: () -> NSColor) -> NSColor {
        var result = NSColor.selectionAccent
        appearance.performAsCurrentDrawingAppearance { result = body() }
        return result
    }

    private static func luminance(_ color: NSColor) -> Double {
        guard let rgb = color.usingColorSpace(.sRGB) else { return 0 }
        func linear(_ value: CGFloat) -> Double {
            let value = Double(value)
            return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(rgb.redComponent) + 0.7152 * linear(rgb.greenComponent) + 0.0722 * linear(rgb.blueComponent)
    }
}

/// The selected row's chrome: a system-accent tint under the row's own label
/// text, and an outline in the readable accent as the cue that is not a color,
/// for Increase Contrast and Differentiate Without Color.
struct OverlayAccentSelection: Equatable {
    static let fillOpacity = 0.2

    let fill: Color
    let outline: Color?

    var showsOutline: Bool { outline != nil }

    static func style(
        increasedContrast: Bool,
        differentiateWithoutColor: Bool
    ) -> OverlayAccentSelection {
        OverlayAccentSelection(
            fill: Color.selectionAccent.opacity(fillOpacity),
            outline: increasedContrast || differentiateWithoutColor ? .selectionAccentText : nil
        )
    }
}
#endif // os(macOS)
