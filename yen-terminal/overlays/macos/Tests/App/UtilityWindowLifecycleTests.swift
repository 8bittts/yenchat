import AppKit
import Testing
@testable import YEN

@MainActor
struct UtilityWindowLifecycleTests {
    /// Its SwiftUI view keeps running for as long as a closed window holds it.
    @Test func closingAboutReleasesItsWindowAndTheNextShowMakesANewOne() throws {
        let controller = AboutController.shared
        controller._testResetState()
        defer { controller._testResetState() }

        let closed = try #require(controller._testEnsureWindow())
        #expect(closed.contentView != nil)
        controller.hide()
        #expect(!controller._testHasWindow)
        #expect(closed.contentView == nil)
        #expect(closed.delegate == nil)

        let next = try #require(controller._testEnsureWindow())
        #expect(next !== closed)
        #expect(next.contentView != nil)
    }
}
