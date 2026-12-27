import Foundation
import QuartzCore

/// Ticks once for each request, at the display's next refresh. All panes share one thread for it,
/// so a busy main thread cannot stop the output.
final class DisplayClock: Sendable {
    private struct Shared: @unchecked Sendable { let loop: RunLoop }

    private static let shared: Shared = {
        nonisolated(unsafe) var made: RunLoop?
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread {
            let loop = RunLoop.current
            // A run loop without a source returns at once.
            loop.add(Port(), forMode: .common)
            made = loop
            ready.signal()
            while true { loop.run(mode: .default, before: .distantFuture) }
        }
        thread.name = "yen.display"
        thread.qualityOfService = .userInteractive
        thread.start()
        ready.wait()
        return Shared(loop: made!)
    }()

    // Only the shared thread touches the link after init.
    private struct Link: @unchecked Sendable { let link: CADisplayLink }
    private let link: Link

    @MainActor
    init(_ make: PaneScreen.Link, tick: @escaping @Sendable () -> Void) {
        link = Link(link: make(Target(tick), #selector(Target.fire)))
        link.link.isPaused = true
        link.link.add(to: Self.shared.loop, forMode: .common)
    }

    func resume() { perform { $0.isPaused = false } }

    func stop() { perform { $0.invalidate() } }

    private func perform(_ body: @escaping @Sendable (CADisplayLink) -> Void) {
        Self.shared.loop.perform(inModes: [.common]) { [link] in body(link.link) }
        CFRunLoopWakeUp(Self.shared.loop.getCFRunLoop())
    }

    private final class Target: NSObject {
        private let tick: @Sendable () -> Void
        init(_ tick: @escaping @Sendable () -> Void) { self.tick = tick }
        @objc func fire(_ link: CADisplayLink) {
            link.isPaused = true
            tick()
        }
    }
}
