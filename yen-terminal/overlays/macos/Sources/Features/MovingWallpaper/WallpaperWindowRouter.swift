import AppKit
import CoreMedia

/// Reconciles per-display `WallpaperWindowController` instances against a plan.
/// Knows nothing about modes, Spaces, or persistence — the caller hands in a
/// plan for each screen and reads back current playback positions
/// keyed by `CGDirectDisplayID`, then translates to its own state keys.
@MainActor
final class WallpaperWindowRouter {

    struct Plan {
        let url: URL
        let type: WallpaperFileType
        let resumeTime: CMTime?
    }

    private var controllers: [CGDirectDisplayID: WallpaperWindowController] = [:]
    private var isMuted = true
    /// The connected displays in the system's order, the main display first.
    private var displayOrder: [CGDirectDisplayID] = []
    var onPlaybackFailure: ((URL, String) -> Void)?

    /// Bring every connected screen in sync with its plan, and close the panels
    /// whose screens are gone or whose plan is nil.
    func reconcile(screens: [NSScreen], plan: (NSScreen) -> Plan?) {
        displayOrder = screens.compactMap(\.displayID)
        for id in controllers.keys where !displayOrder.contains(id) {
            controllers.removeValue(forKey: id)?.close()
        }
        for screen in screens {
            guard let id = screen.displayID else { continue }
            guard let plan = plan(screen) else {
                controllers.removeValue(forKey: id)?.close()
                continue
            }
            // An existing panel stays, so the desktop does not flash through
            // while a new clip loads.
            let controller = controllers[id] ?? WallpaperWindowController(screen: screen)
            controllers[id] = controller
            controller.reposition(to: screen)
            if controller.currentURL != plan.url { install(plan, in: controller) }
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

    private func install(_ plan: Plan, in controller: WallpaperWindowController) {
        let fail: (URL, String) -> Void = { [weak self, weak controller] url, message in
            // Without its panel the desktop picture shows, and choosing the file again loads it again.
            if let self, let controller, let id = controllers.first(where: { $0.value === controller })?.key {
                controllers.removeValue(forKey: id)
                controller.close()
                updateSound()
            }
            self?.onPlaybackFailure?(url, message)
        }
        switch plan.type {
        case .video:
            let videoView = VideoWallpaperView(frame: .zero)
            videoView.onFailure = fail
            videoView.onSilent = { [weak self] in self?.updateSound() }
            controller.show(videoView, url: plan.url)
            videoView.loadVideo(url: plan.url, resumeTime: plan.resumeTime)
        case .gif:
            let gifView = GIFWallpaperView(frame: .zero)
            gifView.onFailure = fail
            controller.show(gifView, url: plan.url)
            gifView.loadGIF(url: plan.url)
        }
    }
}
