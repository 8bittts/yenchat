import AppKit
import QuartzCore

/// Quick Terminal's reveal, applied at a terminal window's left edge.
///
/// Ghostty's Quick Terminal (`QuickTerminalPosition.setInitial`/`setFinal`) keeps
/// its full size, starts one full extent past the screen edge at alpha 0, and
/// slides rigidly to rest while fading in, so the screen edge hides it until it
/// arrives. The transient Tab Sidebar rests inside a terminal window, so this view
/// supplies that edge: it clips to its bounds, parks its content one full extent
/// past it, and slides it to rest through `SlidingUtilityPanel.transition`,
/// the same envelope Quick Terminal runs.
///
/// The content's extent is constant and never animates from zero, so SwiftUI lays
/// out once and only translates. `wantsLayer` is scoped to this view, never to a
/// terminal container, so the terminal's Metal compositing is untouched. Geometry
/// assumes the default non-flipped (bottom-left origin) coordinate system.
@MainActor
final class EdgeRevealView: NSView {
    enum Phase {
        case entering
        case exiting
    }

    struct Corners: Equatable {
        var radius: CGFloat
        var mask: CACornerMask

        static let none = Corners(radius: 0, mask: [])
    }

    private var extentConstraint: NSLayoutConstraint?
    private var slideConstraint: NSLayoutConstraint?
    private(set) var isRevealed = false

    /// Continuous rounding applied by the clip. A panel resting flush inside a window
    /// rounds the outer corners it shares with the window to the window's radius.
    var corners: Corners = .none {
        didSet { applyCorners(to: layer) }
    }

    override var isFlipped: Bool { false }

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.masksToBounds = true
        applyCorners(to: layer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("EdgeRevealView does not support nib/storyboard instantiation")
    }

    // Re-assert the clip and corners when AppKit swaps the backing layer
    // (backing-scale changes when the window moves screens), even mid-slide.
    override func makeBackingLayer() -> CALayer {
        let layer = super.makeBackingLayer()
        layer.masksToBounds = true
        applyCorners(to: layer)
        return layer
    }

    /// The width of the content.
    var extent: CGFloat { extentConstraint?.constant ?? 0 }

    /// The offset that parks the content one full extent past the edge.
    var parkedOffset: CGFloat { -extent }

    var slideOffset: CGFloat { slideConstraint?.constant ?? 0 }

    /// Installs `content` at a constant `extent`, parked behind the edge at alpha 0.
    func embed(_ content: NSView, extent: CGFloat) {
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)

        let extentConstraint = content.widthAnchor.constraint(equalToConstant: extent)
        let slideConstraint = content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: -extent)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: topAnchor),
            content.bottomAnchor.constraint(equalTo: bottomAnchor),
            extentConstraint,
            slideConstraint,
        ])
        self.extentConstraint = extentConstraint
        self.slideConstraint = slideConstraint
        isRevealed = false
        alphaValue = 0
    }

    /// Vendor `setInitial`: hidden behind the edge at alpha 0, laid out without animation.
    func park() {
        isRevealed = false
        slideConstraint?.constant = parkedOffset
        alphaValue = 0
        layoutSubtreeIfNeeded()
    }

    /// At rest and opaque without animation, for re-anchoring a surface already on screen.
    func showAtRest() {
        isRevealed = true
        slideConstraint?.constant = 0
        alphaValue = 1
        layoutSubtreeIfNeeded()
    }

    /// The only enter and exit motion for edge-revealed surfaces: one full extent
    /// of rigid travel plus the alpha fade, inside the shared Quick Terminal
    /// envelope. Reduce Motion passes a zero duration through this same path.
    func slide(
        _ phase: Phase,
        duration: TimeInterval,
        completion: (@MainActor @Sendable () -> Void)? = nil
    ) {
        let entering = phase == .entering
        isRevealed = entering
        slideConstraint?.constant = entering ? 0 : parkedOffset
        needsLayout = true
        SlidingUtilityPanel.transition(
            duration: duration,
            changes: {
                self.animator().alphaValue = entering ? 1 : 0
                // `animator().layoutSubtreeIfNeeded()`, not a bare call, is what
                // plays the constraint change as an animation.
                self.animator().layoutSubtreeIfNeeded()
            },
            completion: completion
        )
    }

    private func applyCorners(to layer: CALayer?) {
        guard let layer else { return }
        layer.cornerRadius = corners.radius
        layer.cornerCurve = .continuous
        layer.maskedCorners = corners.mask
    }
}

/// Geometry for a utility panel that rests flush inside a terminal window's content
/// area, against the left edge, the way Quick Terminal rests against a screen edge.
enum EdgeRevealPanelGeometry {
    /// Ghostty's titled-window radius, used when AppKit does not expose the live one.
    static let fallbackWindowCornerRadius: CGFloat = 16

    /// The rest frame: full content-area height, `width` wide, flush with the left edge.
    static func restFrame(contentFrame: NSRect, width: CGFloat) -> NSRect {
        NSRect(origin: contentFrame.origin, size: NSSize(width: width, height: contentFrame.height))
    }

    /// The outer corners a panel at `panelFrame` shares with the window frame. They
    /// must take the window's own radius, or the panel's square corner shows past
    /// the window's rounded one.
    static func sharedWindowCorners(panelFrame: NSRect, windowFrame: NSRect) -> CACornerMask {
        let tolerance: CGFloat = 0.5
        var mask: CACornerMask = []
        if abs(panelFrame.minY - windowFrame.minY) <= tolerance { mask.insert(.layerMinXMinYCorner) }
        if abs(panelFrame.maxY - windowFrame.maxY) <= tolerance { mask.insert(.layerMinXMaxYCorner) }
        return mask
    }

    /// The radius AppKit gives the window now, 0 for square corners, or nil when AppKit does not expose it.
    @MainActor
    static func liveCornerRadius(of window: NSWindow) -> CGFloat? {
        guard window.responds(to: Selector(("_cornerRadius"))) else { return nil }
        return window.value(forKey: "_cornerRadius") as? CGFloat
    }

    @MainActor
    static func windowCornerRadius(of window: NSWindow) -> CGFloat {
        guard let radius = liveCornerRadius(of: window), radius > 0 else { return fallbackWindowCornerRadius }
        return radius
    }

    /// Positions `panel` at rest inside `window` against its left edge, and rounds the corners
    /// its `EdgeRevealView` content shares with the window.
    @MainActor
    static func place(_ panel: NSWindow, in window: NSWindow, width: CGFloat) {
        let contentFrame = window.convertToScreen(window.contentLayoutRect)
        let frame = restFrame(contentFrame: contentFrame, width: width)
        panel.setFrame(frame, display: true)
        (panel.contentView as? EdgeRevealView)?.corners = .init(
            radius: windowCornerRadius(of: window),
            mask: sharedWindowCorners(panelFrame: frame, windowFrame: window.frame)
        )
    }
}
