import AppKit

/// A copy of what a pasteboard holds, for a restore after YEN used it.
struct DictationPasteboardSnapshot {
    private let items: [NSPasteboardItem]

    static func capture(from pasteboard: NSPasteboard) -> DictationPasteboardSnapshot {
        let copies = (pasteboard.pasteboardItems ?? []).map { item in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) { copy.setData(data, forType: type) }
            }
            return copy
        }
        return DictationPasteboardSnapshot(items: copies.filter { !$0.types.isEmpty })
    }

    func restore(to pasteboard: NSPasteboard) {
        pasteboard.clearContents()
        if !items.isEmpty { pasteboard.writeObjects(items) }
    }
}

enum DictationClipboardRestorePolicy {
    static func shouldRestorePasteboard(
        currentChangeCount: Int,
        expectedChangeCount: Int
    ) -> Bool {
        currentChangeCount == expectedChangeCount
    }
}

/// Gives the clipboard back to the user after an insertion, unless a newer copy is on it.
@MainActor
final class DictationClipboardRestoreScheduler {
    typealias Action = @MainActor () -> Void
    typealias Schedule = (_ delay: TimeInterval, _ action: @escaping Action) -> Void

    static let delay: TimeInterval = 0.3

    private let capture: (NSPasteboard) -> DictationPasteboardSnapshot
    private let schedule: Schedule
    private var pending: (userClipboard: DictationPasteboardSnapshot, changeCount: Int)?

    init(
        capture: @escaping (NSPasteboard) -> DictationPasteboardSnapshot = DictationPasteboardSnapshot.capture(from:),
        schedule: @escaping Schedule = DictationClipboardRestoreScheduler.liveSchedule
    ) {
        self.capture = capture
        self.schedule = schedule
    }

    /// What the user copied. While a restore is due, the pasteboard holds a transcript.
    func userClipboard(on pasteboard: NSPasteboard) -> DictationPasteboardSnapshot {
        if let pending, pending.changeCount == pasteboard.changeCount { return pending.userClipboard }
        return capture(pasteboard)
    }

    /// `changeCount` is the count right after YEN wrote the transcript.
    func scheduleRestore(
        of userClipboard: DictationPasteboardSnapshot,
        to pasteboard: NSPasteboard,
        changeCount: Int
    ) {
        pending = (userClipboard, changeCount)
        schedule(Self.delay) { [weak self] in
            if self?.pending?.changeCount == changeCount { self?.pending = nil }
            guard pasteboard.changeCount == changeCount else { return }
            userClipboard.restore(to: pasteboard)
        }
    }

    // `nonisolated` so it matches the non-isolated `Schedule` type; the main
    // queue runs the action, so it asserts main-actor isolation synchronously.
    nonisolated private static func liveSchedule(
        delay: TimeInterval,
        action: @escaping Action
    ) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            MainActor.assumeIsolated {
                action()
            }
        }
    }
}
