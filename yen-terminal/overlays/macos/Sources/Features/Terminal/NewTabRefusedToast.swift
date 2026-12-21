import AppKit
import SwiftUI

/// Why a new tab cannot open in a window, and the step that works there.
enum NewTabRefusal: String, CaseIterable {
    /// Non-native full screen drops the titled style that native tabs need.
    case fullScreen
    case quickTerminal
    /// `window-decoration = none`.
    case noWindowDecorations

    var message: String {
        switch self {
        case .fullScreen: return "New tabs do not open in this full-screen mode"
        case .quickTerminal: return "The Quick Terminal has no tabs"
        case .noWindowDecorations: return "Tabs need window decorations, which the config turns off"
        }
    }

    var actionTitle: String {
        switch self {
        case .fullScreen: return "Exit Full Screen"
        case .quickTerminal, .noWindowDecorations: return "New Window"
        }
    }

    var actionAccessibilityHint: String {
        switch self {
        case .fullScreen: return "Leaves full screen, where a new tab can open"
        case .quickTerminal, .noWindowDecorations: return "Opens a new terminal window"
        }
    }

    /// Shows the reason in `window`, where the user asked for the tab. A surface
    /// with no window has nowhere to show it.
    func post(in window: NSWindow?) {
        guard let window else { return }
        NotificationCenter.default.post(
            name: .yenNewTabRefusedToast,
            object: nil,
            userInfo: [
                Notification.Name.yenNewTabRefusedReasonKey: rawValue,
                Notification.Name.yenNewTabRefusedWindowNumberKey: window.windowNumber,
            ]
        )
    }

    @MainActor
    func act(in window: NSWindow?) {
        switch self {
        case .fullScreen:
            // The user can leave full screen while the toast is up, and a toggle
            // would then enter it again.
            guard let controller = window?.windowController as? BaseTerminalController,
                  let style = controller.fullscreenStyle, style.isFullscreen else { return }
            controller.toggleFullscreen(mode: style.fullscreenMode)
        case .quickTerminal, .noWindowDecorations:
            AppDelegate.shared?.newWindow(nil)
        }
    }
}

/// The terminal toast for a refused new tab.
struct NewTabRefusedToast: View {
    /// Set to a new `UUID()` each time the toast should appear.
    @Binding var trigger: UUID?
    let refusal: NewTabRefusal
    let window: NSWindow?

    var body: some View {
        MessageToast(
            trigger: $trigger,
            message: refusal.message,
            iconName: "info.circle.fill",
            tintColor: .secondary,
            actionTitle: refusal.actionTitle,
            actionAccessibilityHint: refusal.actionAccessibilityHint,
            action: { refusal.act(in: window) }
        )
    }
}

#Preview {
    NewTabRefusedToast(
        trigger: .constant(UUID()),
        refusal: .fullScreen,
        window: nil
    )
        .frame(width: 400, height: 300)
        .background(Color.gray.opacity(0.3))
}
