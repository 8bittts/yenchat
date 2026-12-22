import Foundation

/// A repeating timer for a permission the user can change in System Settings
/// while Settings shows it. The caller starts it with its pane and stops it.
@MainActor
final class SettingsPermissionPollingController {
    private var timer: Timer?

    /// True while the polling timer is scheduled.
    var isActive: Bool {
        timer != nil
    }

    /// (Re)start polling, invoking `onTick` on the main actor every interval.
    func start(interval: TimeInterval = 4.0, tolerance: TimeInterval = 0.6, onTick: @escaping @MainActor () -> Void) {
        stop()
        let timer = Timer(timeInterval: interval, repeats: true) { _ in
            Task { @MainActor in
                onTick()
            }
        }
        timer.tolerance = tolerance
        // Common mode so the re-poll keeps firing during menu/scroll/resize tracking.
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }
}
