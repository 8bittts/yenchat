import AppKit

extension Notification.Name {
    /// Distributed Notification for DockTilePlugin to update icon
    ///
    /// YEN -> DockTilePlugin
    static let yenIconDidChange = Notification.Name("com.yenchat.yen.iconDidChange")
}
