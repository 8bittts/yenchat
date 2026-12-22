import AppKit
import CoreMedia

/// Reconciles per-display `WallpaperWindowController` instances against a plan.
/// Knows nothing about modes, Spaces, or persistence — the caller hands in a
/// plan for each screen and reads back current playback positions
/// keyed by `CGDirectDisplayID`, then translates to its own state keys.
@MainActor
final class WallpaperWindowRouter {

    struct Plan: Equatable {
        let url: URL
        let type: WallpaperFileType
        let resumeTime: CMTime?
    }

    /// One reconciliation outcome for a single display. Kept separate from the
    /// AppKit effects so the branch matrix is unit-testable.
    enum ReconcileAction: Equatable {
        case create(CGDirectDisplayID)
        case reposition(CGDirectDisplayID)
        case replace(CGDirectDisplayID)
        case remove(CGDirectDisplayID)
    }

    /// Pure decision: given the connected displays, the URL each existing
    /// controller is showing, and the planned URL per display, decide what to do.
    /// Deterministic order (connected sorted, then disconnected removals sorted).
    nonisolated static func reconcileActions(
        connectedDisplayIDs: [CGDirectDisplayID],
        existingURLs: [CGDirectDisplayID: URL],
        plannedURLs: [CGDirectDisplayID: URL]
    ) -> [ReconcileAction] {
        var actions: [ReconcileAction] = []

        for id in connectedDisplayIDs.sorted() {
            if let planned = plannedURLs[id] {
                if let existing = existingURLs[id] {
                    actions.append(existing == planned ? .reposition(id) : .replace(id))
                } else {
                    actions.append(.create(id))
                }
            } else if existingURLs[id] != nil {
                actions.append(.remove(id))
            }
        }

        let connected = Set(connectedDisplayIDs)
        for id in existingURLs.keys.sorted() where !connected.contains(id) {
            actions.append(.remove(id))
        }

        return actions
    }

    private var controllers: [CGDirectDisplayID: WallpaperWindowController] = [:]
    private var isMuted = true
    /// The connected displays in the system's order, the main display first.
    private var displayOrder: [CGDirectDisplayID] = []
    var onPlaybackFailure: ((URL, String) -> Void)?

    /// Bring every connected screen in sync with its plan, creating/replacing
    /// controllers where the URL differs and tearing down ones whose screens
    /// are gone or whose plan is nil.
    func reconcile(screens: [NSScreen], plan: (NSScreen) -> Plan?) {
        let screensByID = Dictionary(
            uniqueKeysWithValues: screens.compactMap { screen in
                screen.displayID.map { ($0, screen) }
            }
        )
        let plansByID = screensByID.compactMapValues(plan)
        displayOrder = screens.compactMap(\.displayID)
        let existingURLs = controllers.compactMapValues { $0.currentURL }

        let actions = Self.reconcileActions(
            connectedDisplayIDs: Array(screensByID.keys),
            existingURLs: existingURLs,
            plannedURLs: plansByID.mapValues { $0.url }
        )

        for action in actions {
            switch action {
            case .remove(let id):
                controllers.removeValue(forKey: id)?.close()
            case .reposition(let id):
                if let screen = screensByID[id] {
                    controllers[id]?.reposition(to: screen)
                }
            case .create(let id):
                if let screen = screensByID[id], let plan = plansByID[id] {
                    controllers[id] = makeController(screen: screen, plan: plan)
                }
            case .replace(let id):
                // Keep the existing panel so the desktop does not flash through
                // while the new clip loads.
                if let screen = screensByID[id], let plan = plansByID[id], let existing = controllers[id] {
                    existing.reposition(to: screen)
                    install(plan, in: existing)
                }
            }
        }
        updateSound()
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
        updateSound()
    }

    /// Players on several displays are not in step, so only one is heard: the
    /// main display's, or the first other one that has sound.
    private func updateSound() {
        let audible = isMuted ? nil : displayOrder.first { controllers[$0]?.hasSound == true }
        for (id, controller) in controllers {
            controller.setMuted(id != audible)
        }
    }

    func setPlaybackSuspended(_ suspended: Bool) {
        for controller in controllers.values {
            controller.setPowerSuspended(suspended)
        }
    }

    /// Read each live video's current playback time. Caller stores them keyed
    /// by `DesktopKey` according to its mode/space awareness.
    func currentPlaybackTimes() -> [CGDirectDisplayID: CMTime] {
        controllers.compactMapValues(\.playbackTime)
    }

    /// Close every controller and clear the routing table.
    func closeAll() {
        for controller in controllers.values {
            controller.close()
        }
        controllers.removeAll()
    }

    private func makeController(screen: NSScreen, plan: Plan) -> WallpaperWindowController {
        let controller = WallpaperWindowController(screen: screen)
        install(plan, in: controller)
        return controller
    }

    private func install(_ plan: Plan, in controller: WallpaperWindowController) {
        switch plan.type {
        case .video:
            let videoView = VideoWallpaperView(frame: .zero)
            videoView.onFailure = onPlaybackFailure
            videoView.onSilent = { [weak self] in self?.updateSound() }
            controller.show(videoView, url: plan.url)
            videoView.loadVideo(url: plan.url, resumeTime: plan.resumeTime)
        case .gif:
            let gifView = GIFWallpaperView(frame: .zero)
            gifView.onFailure = onPlaybackFailure
            controller.show(gifView, url: plan.url)
            gifView.loadGIF(url: plan.url)
        }
    }
}
