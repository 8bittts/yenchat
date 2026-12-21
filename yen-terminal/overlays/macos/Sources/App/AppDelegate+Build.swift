#if os(macOS)
import AppKit
import UserNotifications

/// The one observer of the build notification stream, which
/// `.claude/hooks/notify-complete.sh` and `scripts/lib/zip-notify.sh` post
/// (`_docs/13-desktop-features.md` → Build Notification Stream). Each message
/// becomes a managed notification and the Tab Sidebar's build status.
extension AppDelegate {
    /// Called once at launch; the app delegate lives for the process, so the
    /// observer is never removed.
    func setupBuildNotificationObserver() {
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleBuildNotification(_:)),
            name: .yenBuildNotification,
            object: nil
        )
    }

    @MainActor
    @objc private func handleBuildNotification(_ notification: Notification) {
        handleServiceNotification(notification, service: .build, fallbackTitle: "YEN Terminal")
        TabSidebarBuildStatusStore.shared.record(notification)
    }
}
#endif // os(macOS)
