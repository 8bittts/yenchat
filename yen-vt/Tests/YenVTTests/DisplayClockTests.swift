import AppKit
import QuartzCore
import Synchronization
import Testing
@testable import YenVT

@MainActor
struct DisplayClockTests {
    /// A display link that refreshes when the test says so, and notes each start and stop.
    private final class Link: CADisplayLink, @unchecked Sendable {
        struct State {
            var paused = false, changes = [Bool]()
            nonisolated(unsafe) var loop: RunLoop?
        }
        let state = Mutex(State())
        nonisolated(unsafe) var target: NSObject?
        nonisolated(unsafe) var selector: Selector?

        override var isPaused: Bool {
            get { state.withLock { $0.paused } }
            set { state.withLock { $0.paused = newValue; $0.changes.append(newValue) } }
        }
        override func add(to loop: RunLoop, forMode mode: RunLoop.Mode) { state.withLock { $0.loop = loop } }
        override func invalidate() {}

        /// One refresh of the display, on the thread of the clock and after all that waits there.
        func refresh() throws {
            let loop = try #require(state.withLock { $0.loop }).getCFRunLoop(), done = DispatchSemaphore(value: 0)
            CFRunLoopPerformBlock(loop, CFRunLoopMode.commonModes.rawValue) { [self] in
                if !isPaused { _ = target?.perform(selector, with: self) }
                done.signal()
            }
            CFRunLoopWakeUp(loop)
            try #require(done.wait(timeout: .now() + 3) == .success)
        }
    }

    /// renderer/generic.zig drawFrameLocked: the link runs while there is something to draw, and stops at a
    /// refresh that finds nothing. A start and a stop for each frame cost more than the refresh.
    @Test func theLinkRunsOnWhileEachRefreshIsWanted() throws {
        let link = Link(), ticks = Mutex(0)
        let clock = DisplayClock({ target, selector in
            link.target = target as? NSObject
            link.selector = selector
            return link
        }) { ticks.withLock { $0 += 1 } }
        try link.refresh()
        #expect(ticks.withLock { $0 } == 0)
        for _ in 0..<3 {
            clock.resume()
            try link.refresh()
        }
        #expect(ticks.withLock { $0 } == 3)
        #expect(link.state.withLock { $0.changes } == [true, false])
        try link.refresh()
        try link.refresh()
        #expect(ticks.withLock { $0 } == 3)
        #expect(link.state.withLock { $0.changes } == [true, false, true])
        clock.resume()
        try link.refresh()
        #expect(ticks.withLock { $0 } == 4)
        #expect(link.state.withLock { $0.changes } == [true, false, true, false])
    }
}
