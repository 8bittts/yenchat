import AppKit
import Combine
import SwiftUI

/// Shows a known update at the start of the titlebar, beside the window
/// buttons, in the same row as the workspace tabs.
///
/// It is not a toolbar item: once the tab bar sits in the toolbar, NSToolbar
/// has no room left and moves every item into its overflow menu. Like the tab
/// bar, the status is placed straight into the toolbar's view, and the tabs
/// start after it. A window without titlebar tabs, or in full screen, shows
/// nothing over its content; the badge on "Check for Updates…" is its signal.
@MainActor
final class UpdateTitlebarStatus {
    private weak var window: TitlebarTabsTahoeTerminalWindow?
    private let host: NSView
    private var hostConstraints: [NSLayoutConstraint] = []
    private weak var foundToolbarView: NSView?

    /// Space between the zoom button and the status, matching the gap
    /// between the window buttons.
    private static let buttonGap: CGFloat = 12

    /// Returns nil for any window without titlebar tabs.
    init?(window: NSWindow?, controller: UpdateController?) {
        guard let controller, let window = window as? TitlebarTabsTahoeTerminalWindow else { return nil }
        self.window = window
        let settings = controller.settingsModel
        host = NonDraggableHostingView(rootView: UpdateTab(model: controller.viewModel, settings: settings))
        host.translatesAutoresizingMaskIntoConstraints = false
        host.isHidden = !settings.signalVisible
        observeUpdateSignal({ [weak self] in self == nil ? nil : settings.signalVisible }) { [weak self] visible in
            MainActor.assumeIsolated {
                guard let self, self.host.isHidden == visible else { return }
                self.host.isHidden = !visible
                self.attach()
            }
        }
    }

    /// Places the status in the window's current toolbar view. AppKit moves
    /// the titlebar into another window in full screen and back, so the
    /// container calls this again after each layout; it does nothing when the
    /// status is already in place.
    func attach() {
        guard let window else { return }
        let toolbarView = currentToolbarView()
        if host.superview !== toolbarView {
            NSLayoutConstraint.deactivate(hostConstraints)
            hostConstraints = []
            host.removeFromSuperview()
            if let toolbarView {
                toolbarView.addSubview(host)
                hostConstraints = [
                    host.leadingAnchor.constraint(equalTo: toolbarView.leadingAnchor, constant: leadingInset(in: toolbarView)),
                    host.centerYAnchor.constraint(equalTo: toolbarView.centerYAnchor),
                ]
                NSLayoutConstraint.activate(hostConstraints)
            }
        } else if let toolbarView, let leading = hostConstraints.first {
            let inset = leadingInset(in: toolbarView)
            if leading.constant != inset { leading.constant = inset }
        }
        window.workspaceTabs.place(after: host.superview == nil || host.isHidden ? nil : host, as: .update)
    }

    func detach() {
        window?.workspaceTabs.place(after: nil, as: .update)
        NSLayoutConstraint.deactivate(hostConstraints)
        hostConstraints = []
        host.removeFromSuperview()
    }

    /// The toolbar view of the window's titlebar. A layout pass runs this, so it
    /// searches by class name only when the view it found has left the titlebar.
    /// The window names its titlebar in full screen too, where AppKit shows it
    /// in another window.
    private func currentToolbarView() -> NSView? {
        guard let titlebar = window?.titlebarView else { return nil }
        if let foundToolbarView, foundToolbarView.isDescendant(of: titlebar) { return foundToolbarView }
        foundToolbarView = titlebar.firstDescendant(withClassName: "NSToolbarView")
        return foundToolbarView
    }

    private func leadingInset(in toolbarView: NSView) -> CGFloat {
        guard let zoom = window?.standardWindowButton(.zoomButton), !zoom.isHidden,
              let superview = zoom.superview else { return Self.buttonGap }
        return superview.convert(zoom.frame, to: toolbarView).maxX + Self.buttonGap
    }
}

/// The update status drawn like a native tab: a glass capsule with the state
/// icon, then the status in the tab title font. Clicking it opens the Updates
/// section in Settings > General.
struct UpdateTab: View {
    /// Sparkle's state, for the icon and its progress ring.
    @ObservedObject var model: UpdateViewModel
    let settings: UpdateSettingsModel
    var height = WorkspaceTabStrip.trackHeight

    /// The tab title font, so the status reads at the same size as the tabs.
    static let titleFont = NSFont.systemFont(ofSize: NSFont.systemFontSize)
    static let maximumTextWidth: CGFloat = 240

    var body: some View {
        if settings.signalVisible {
            button
        }
    }

    private var button: some View {
        let capsule = settings.capsule
        return Button(action: activate) {
            HStack(spacing: 6) {
                UpdateBadge(model: model)
                    .foregroundStyle(model.iconColor)
                    .frame(width: 14, height: 14)
                Text(capsule.capsuleText)
                    .font(Font(Self.titleFont))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: Self.textWidth(for: capsule.capsuleWidthText), alignment: .leading)
            }
            .padding(.horizontal, 10)
            .frame(height: height)
            .glassEffect(.regular, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(capsule.capsuleText)
        .accessibilityLabel(capsule.capsuleText)
        .accessibilityHint("Opens Updates in Settings.")
    }

    private func activate() {
        settings.userActed()
        settings.openSettings()
    }

    /// A fixed width for the longest text of the current state, so progress
    /// updates do not resize the item. A failure's text has no limit of its own, and the
    /// tabs start after the capsule, so a long one ends in an ellipsis.
    static func textWidth(for text: String) -> CGFloat {
        let size = (text as NSString).size(withAttributes: [.font: titleFont])
        return min(ceil(size.width), maximumTextWidth)
    }
}

/// The inherited `TerminalWindow` names this view for its titlebar update
/// accessory. It draws the same capsule as the titlebar-tabs windows, so a
/// window with a native titlebar has the same signal.
struct UpdatePill: View {
    @ObservedObject var model: UpdateViewModel

    /// A titlebar without tabs in it is 32 pt high, and the accessory keeps 5 pt
    /// above the capsule. At the tabs' own height it would touch the tab bar below.
    static let height: CGFloat = 22

    var body: some View {
        if let settings = AppDelegate.shared?.updateController.settingsModel {
            UpdateTab(model: model, settings: settings, height: Self.height)
        }
    }
}
