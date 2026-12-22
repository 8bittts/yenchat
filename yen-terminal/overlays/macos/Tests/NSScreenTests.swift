import AppKit
import Testing
@testable import YEN

struct NSScreenExtensionTests {
    @Test func aResizedWindowIsNoLargerThanTheVisiblePartOfItsDisplay() {
        let visible = NSSize(width: 2056, height: 1289)
        #expect(YENGeometryClamp.sanitize(size: NSSize(width: 2057, height: 1290), visibleSize: visible) == visible)
        let smaller = NSSize(width: 1000, height: 700)
        #expect(YENGeometryClamp.sanitize(size: smaller, visibleSize: visible) == smaller)
    }

    /// `window-position-x` and `-y` count from the top left corner of the visible part.
    @Test func aWindowPositionCountsFromTheTopLeftOfItsDisplay() {
        let size = CGSize(width: 400, height: 300)
        let onTheFirst = MockNSScreen(visibleFrame: NSRect(x: 0, y: 100, width: 1000, height: 800))
        #expect(onTheFirst.origin(fromTopLeftOffsetX: 15, offsetY: 15, windowSize: size) == CGPoint(x: 15, y: 585))
        let beside = MockNSScreen(visibleFrame: NSRect(x: 1440, y: 0, width: 1920, height: 1080))
        #expect(beside.origin(fromTopLeftOffsetX: 100, offsetY: 50, windowSize: size) == CGPoint(x: 1540, y: 730))
    }

    /// After a display change, the Quick Terminal forgets a display that has been away for
    /// 14 days, and it keeps the 10 displays it saw last.
    @Test func theQuickTerminalForgetsDisplaysThatStayAway() {
        func size(seen daysAgo: Double) -> QuickTerminalScreenStateCache.DisplayEntry {
            .init(
                frame: .zero, screenSize: .zero, scale: 2,
                lastSeen: Date(timeIntervalSinceNow: -daysAgo * 24 * 60 * 60)
            )
        }
        func daysKept(_ days: [Double]) -> [Int] {
            let entries = days.map { (UUID(), size(seen: $0)) }
            let cache = QuickTerminalScreenStateCache(stateByDisplay: Dictionary(uniqueKeysWithValues: entries))
            NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil)
            return cache.stateByDisplay.values
                .map { Int((-$0.lastSeen.timeIntervalSinceNow / (24 * 60 * 60)).rounded()) }.sorted()
        }
        #expect(daysKept([1, 13, 15]) == [1, 13])
        #expect(daysKept((1...12).map(Double.init)) == Array(1...10))
    }
}

private final class MockNSScreen: NSScreen {
    private let mockVisibleFrame: NSRect

    init(visibleFrame: NSRect) {
        self.mockVisibleFrame = visibleFrame
        super.init()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var visibleFrame: NSRect { mockVisibleFrame }
}
