import Foundation
import OSLog

extension ScratchpadController {
    nonisolated private static let scratchpadPersistenceLogger = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "com.yenchat.yen",
        category: "ScratchpadController"
    )

    func scheduleSave() {
        guard hasLoadedPersistedText else { return }
        saveWorkItem?.cancel()
        let snapshot = text
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.persistenceQueue.async { self.persist(snapshot) }
        }
        saveWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }

    /// Write any pending edit now.
    ///
    /// `blocking` is only correct when the process is about to exit. Everywhere else
    /// it stalls the main thread on `createDirectory` plus an atomic write — and
    /// `persistenceQueue` is `.utility`, so a main-thread `sync` is also a priority
    /// inversion. The close path pays that cost on every app switch away from YEN,
    /// because `handleApplicationDidResignActive` calls `dismiss`.
    ///
    /// The queue is serial, so the async write still lands in order.
    func flushPendingSave(blocking: Bool = false) {
        saveWorkItem?.cancel()
        saveWorkItem = nil
        guard hasLoadedPersistedText else { return }
        let snapshot = text
        if blocking {
            persistenceQueue.sync { persist(snapshot) }
        } else {
            persistenceQueue.async { self.persist(snapshot) }
        }
    }

    /// The notes file is read when the panel is first built, not at launch.
    func loadPersistedTextIfNeeded() {
        guard !hasLoadedPersistedText else { return }
        loadPersistedText()
    }

    func loadPersistedText() {
        hasLoadedPersistedText = true
        isLoadingPersistedText = true
        do {
            text = try storage.load()
        } catch {
            Self.scratchpadPersistenceLogger.error(
                "Scratchpad load failed; preserving the existing file: \(error.localizedDescription, privacy: .public)"
            )
        }
        isLoadingPersistedText = false
        let loaded = text
        persistenceQueue.sync { savedText = loaded }
    }

    /// Runs on `persistenceQueue`. Text the user did not change is not written,
    /// so a close or a quit cannot replace a file changed outside the app, and
    /// a failed save is tried again at the next one.
    nonisolated private func persist(_ text: String) {
        guard text != savedText else { return }
        do {
            try storage.save(text, replacing: savedText)
            savedText = text
        } catch {
            Self.scratchpadPersistenceLogger.error(
                "Scratchpad save failed: \(error.localizedDescription, privacy: .public)"
            )
        }
    }
}
