#if os(macOS)
import Cocoa
import Combine
import SwiftUI

/// The Tab Sidebar's build status per pane, fed by the app's one observer of the
/// build notification stream (`AppDelegate+Build.swift`).
@MainActor
final class TabSidebarBuildStatusStore {
    static let shared = TabSidebarBuildStatusStore()
    private static let signalExpiry: TimeInterval = 120

    private struct Entry {
        let signal: TabSidebarStatusSignal
        let observedAt: Date
    }

    private let now: @MainActor () -> Date
    private var entries: [UUID: Entry] = [:]
    /// False until the sidebar first reads a status, so a build costs the
    /// sidebar nothing while it has never been shown.
    private var isReading = false

    init(now: @escaping @MainActor () -> Date = { Date() }) {
        self.now = now
    }

    func record(_ notification: Notification) {
        guard isReading else { return }
        guard let envelope = ServiceNotificationEnvelope.decode(
            from: notification,
            fallbackTitle: "YEN Terminal"
        ) else {
            return
        }
        guard let rawSurfaceID = ServiceNotificationRouteMetadata(userInfo: notification.userInfo).surfaceID,
              let surfaceID = UUID(uuidString: rawSurfaceID),
              let signal = Self.signal(from: envelope.title) else {
            return
        }

        entries[surfaceID] = Entry(signal: signal, observedAt: now())
        pruneExpired()
        NotificationCenter.default.post(
            name: .yenTabSidebarBuildStatusDidChange,
            object: surfaceID
        )
    }

    func signal(for surfaceID: UUID?) -> TabSidebarStatusSignal? {
        isReading = true
        guard let surfaceID else { return nil }
        pruneExpired()
        return entries[surfaceID]?.signal
    }

    private func pruneExpired() {
        let cutoff = now().addingTimeInterval(-Self.signalExpiry)
        entries = entries.filter { $0.value.observedAt >= cutoff }
    }

    static func signal(from title: String) -> TabSidebarStatusSignal? {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalized = trimmed.hasPrefix("YEN ") ? String(trimmed.dropFirst(4)) : trimmed

        if let failedRange = normalized.range(of: " failed", options: [.caseInsensitive]) {
            let task = String(normalized[..<failedRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            return TabSidebarStatusSignal(summary: "\(task) failed", tone: .error)
        }

        if let completedRange = normalized.range(of: " completed", options: [.caseInsensitive]) {
            let task = String(normalized[..<completedRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            return TabSidebarStatusSignal(summary: "\(task) complete", tone: .success)
        }

        return nil
    }
}

#endif
