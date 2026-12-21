import AppKit
import Testing
@testable import YEN

@Suite(.serialized)
@MainActor
struct UtilityWindowLifecycleTests {
    @Test func closingAboutReleasesWindowAndRecreatesOnNextShow() {
        let controller = AboutController.shared
        controller._testResetState()
        defer {
            controller.hide()
            controller._testResetState()
        }

        let originalWindow = controller._testEnsureWindow()
        #expect(controller._testHasWindow)
        #expect(originalWindow?.contentView != nil)

        controller.hide()
        drainMainRunLoop()

        #expect(!controller._testHasWindow)
        #expect(originalWindow?.contentView == nil)
        #expect(originalWindow?.delegate == nil)

        let recreatedWindow = controller._testEnsureWindow()
        #expect(controller._testHasWindow)
        #expect(recreatedWindow?.contentView != nil)
        if let originalWindow, let recreatedWindow {
            #expect(recreatedWindow !== originalWindow)
        }
    }

    private func drainMainRunLoop(for duration: TimeInterval = 0.02) {
        RunLoop.main.run(until: Date(timeIntervalSinceNow: duration))
    }
}
