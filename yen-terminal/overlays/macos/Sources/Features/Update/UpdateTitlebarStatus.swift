import AppKit
import Combine
import SwiftUI

/// Shows a known update at the start of the titlebar, beside the window
/// buttons, in the same row as the workspace tabs.
///
/// It is a titlebar accessory, so AppKit gives the window title the room after
/// it. A toolbar item would go to the overflow menu once the tabs fill the
/// toolbar. A window without titlebar tabs, one in full screen and one too narrow
/// for the capsule and the tabs show none; the badge on "Check for Updates…" is
/// their signal.
@MainActor
final class UpdateTitlebarStatus {
    private weak var window: TitlebarTabsTahoeTerminalWindow?
    private let accessory = NSTitlebarAccessoryViewController()
    /// The room the capsule needs, or 0 while there is no update to show.
    private var width: CGFloat = 0
    /// The width the accessory was last given.
    private var placedWidth: CGFloat = 0
    private var changeScheduled = false

    /// Space between the zoom button and the capsule, matching the gap
    /// between the window buttons.
    private static let buttonGap: CGFloat = 12
    /// The part of that gap AppKit leaves before a leading accessory.
    private static let systemGap: CGFloat = 9
    /// Where AppKit puts a leading accessory in a window without window buttons.
    private static let systemInset: CGFloat = 18

    /// Returns nil for any window without titlebar tabs.
    init?(window: NSWindow?, controller: UpdateController?) {
        guard let controller, let window = window as? TitlebarTabsTahoeTerminalWindow else { return nil }
        self.window = window
        let settings = controller.settingsModel
        accessory.layoutAttribute = .left
        accessory.view = NonDraggableHostingView(
            rootView: UpdateTab(model: controller.viewModel, settings: settings)
                .padding(.leading, Self.buttonGap - Self.systemGap)
        )
        observeUpdateSignal({ [weak self] in self == nil ? nil : settings.capsuleWidth }) { [weak self] width in
            MainActor.assumeIsolated {
                self?.width = width
                self?.attach()
            }
        }
    }

    /// Shows or hides the capsule for the window's present width and state. The
    /// container calls this in each layout pass, where AppKit takes no change of
    /// the accessories, so a change follows after the pass.
    func attach() {
        guard !changeScheduled, needsChange else { return }
        changeScheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.changeScheduled = false
            if self.needsChange { self.change() }
        }
    }

    func detach() {
        window?.workspaceTabs.place(after: nil, as: .update)
        accessory.removeFromParent()
        window = nil
    }

    private var needsChange: Bool {
        guard let window, window.hasTitleBar else { return false }
        let shown = window.titlebarAccessoryViewControllers.contains(accessory)
        return shown != fits(in: window) || (shown && placedWidth != width)
    }

    private func fits(in window: NSWindow) -> Bool {
        guard width > 0, !window.yenIsEffectivelyFullscreen else { return false }
        return start(in: window) + width + WorkspaceTabStrip.neighborGap + WorkspaceTabStrip.minimumWidth <= window.frame.width
    }

    private func start(in window: NSWindow) -> CGFloat {
        guard let zoom = window.standardWindowButton(.zoomButton), !zoom.isHidden,
              let superview = zoom.superview else { return Self.systemInset + Self.buttonGap - Self.systemGap }
        return superview.convert(zoom.frame, to: nil).maxX + Self.buttonGap
    }

    private func change() {
        guard let window else { return }
        guard fits(in: window) else {
            window.workspaceTabs.place(after: nil, as: .update)
            accessory.removeFromParent()
            return
        }
        placedWidth = width
        // AppKit stretches the view to the titlebar's height only the first time, and a
        // lower one then stands on the lower edge.
        accessory.view.setFrameSize(NSSize(
            width: width + Self.buttonGap - Self.systemGap,
            height: window.frame.height - window.contentLayoutRect.maxY
        ))
        if !window.titlebarAccessoryViewControllers.contains(accessory) {
            window.insertTitlebarAccessoryViewController(accessory, at: 0)
        }
        window.workspaceTabs.place(after: accessory.view, as: .update)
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
    private static let iconSize: CGFloat = 14
    private static let iconGap: CGFloat = 6
    private static let inset: CGFloat = 10

    var body: some View {
        if settings.signalVisible {
            button
        }
    }

    private var button: some View {
        let capsule = settings.capsule
        return Button(action: activate) {
            HStack(spacing: Self.iconGap) {
                UpdateBadge(model: model)
                    .foregroundStyle(model.iconColor)
                    .frame(width: Self.iconSize, height: Self.iconSize)
                Text(capsule.capsuleText)
                    .font(Font(Self.titleFont))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: Self.textWidth(for: capsule.capsuleWidthText), alignment: .leading)
            }
            .padding(.horizontal, Self.inset)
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

    /// The whole capsule's width for `text`.
    static func width(for text: String) -> CGFloat {
        2 * inset + iconSize + iconGap + textWidth(for: text)
    }

    /// A fixed width for the longest text of the current state, so progress
    /// updates do not resize the item. A failure's text has no limit of its own, and the
    /// tabs start after the capsule, so a long one ends in an ellipsis.
    static func textWidth(for text: String) -> CGFloat {
        let size = (text as NSString).size(withAttributes: [.font: titleFont])
        return min(ceil(size.width), maximumTextWidth)
    }
}

private extension UpdateSettingsModel {
    /// The capsule's width, or 0 while no window shows it.
    var capsuleWidth: CGFloat { signalVisible ? UpdateTab.width(for: capsule.capsuleWidthText) : 0 }
}

/// The inherited `TerminalWindow` names this view for its titlebar update
/// accessory. It draws the same capsule as the titlebar-tabs windows, so a
/// window with a native titlebar has the same signal.
struct UpdatePill: View {
    @ObservedObject var model: UpdateViewModel

    /// A titlebar without tabs in it is 32 pt high, and AppKit puts the accessory on
    /// its lower edge. `TerminalWindow` keeps 5 pt above the capsule, so the same 5 pt
    /// below it put the capsule in the middle, clear of the tab bar.
    static let height: CGFloat = 22
    private static let clearance: CGFloat = 5

    var body: some View {
        if let settings = AppDelegate.shared?.updateController.settingsModel {
            UpdateTab(model: model, settings: settings, height: Self.height)
                .padding(.bottom, Self.clearance)
        }
    }
}
