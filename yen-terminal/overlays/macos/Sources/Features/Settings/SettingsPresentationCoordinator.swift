import Foundation

/// Fills an opening Settings window one run-loop turn after it shows, so the
/// window appears before the config read. A close cancels the refresh.
@MainActor
final class SettingsPresentationCoordinator {
    private var generation: UInt64 = 0
    private(set) var hasRefreshTask = false

#if DEBUG
    private(set) var scheduledRefreshCount = 0
#endif

    func scheduleRefresh(_ refresh: @escaping @MainActor () -> Void) {
#if DEBUG
        scheduledRefreshCount += 1
#endif
        generation &+= 1
        let scheduledGeneration = generation
        hasRefreshTask = true
        RunLoop.main.perform { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.hasRefreshTask, self.generation == scheduledGeneration else { return }
                refresh()
                if self.generation == scheduledGeneration {
                    self.hasRefreshTask = false
                }
            }
        }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }

    func cancelRefresh() {
        hasRefreshTask = false
    }

#if DEBUG
    func _testResetMetrics() {
        scheduledRefreshCount = 0
    }
#endif
}
