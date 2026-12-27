import Dispatch
import Synchronization

/// The blink phase follows from the time since the cursor was last shown afresh, so only a drawn frame
/// needs a timer. Ghostty shows it afresh on focus and on output (renderer/Thread.zig, termio/Termio.zig).
final class CursorBlink: Sendable {
    /// Ghostty's CURSOR_BLINK_INTERVAL.
    static let interval: UInt64 = 600_000_000
    private let started = Mutex(DispatchTime.now())

    func restart(at time: DispatchTime = .now()) {
        started.withLock { $0 = time }
    }

    func phase(at now: DispatchTime = .now()) -> (on: Bool, until: DispatchTime) {
        let start = started.withLock { $0.uptimeNanoseconds }
        let flips = now.uptimeNanoseconds < start ? 0 : (now.uptimeNanoseconds - start) / Self.interval
        return (flips.isMultiple(of: 2), DispatchTime(uptimeNanoseconds: start + (flips + 1) * Self.interval))
    }
}
