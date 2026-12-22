import Foundation

/// One action that waits its turn on the main queue. Scheduling again replaces
/// the waiting one, so a burst of changes makes one action.
@MainActor
final class DebouncedAction {
    private var work: DispatchWorkItem?

    var isPending: Bool { work != nil }

    func schedule(after delay: TimeInterval, _ action: @escaping @MainActor () -> Void) {
        cancel()
        // The block must not capture its own item: the two would keep each other alive.
        let work = DispatchWorkItem { [weak self] in
            self?.work = nil
            action()
        }
        self.work = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func cancel() {
        work?.cancel()
        work = nil
    }
}
