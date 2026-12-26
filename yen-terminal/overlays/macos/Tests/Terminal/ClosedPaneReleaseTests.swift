import AppKit
import Testing
@testable import YEN

/// A closed pane keeps its terminal open for as long as something holds its
/// view. Once the pane can no longer be undone, nothing may.
@MainActor
@Suite(.serialized)
struct ClosedPaneReleaseTests {
    // Closing a live window in a test can restart the test host.
    private static var retainedControllers: [TerminalController] = []

    /// One window with 3 panes side by side, focused on the first.
    private func threePanes() throws -> (controller: TerminalController, panes: [YEN.SurfaceView]) {
        let app = try #require(NSApp.delegate as? AppDelegate)
        let engine = try #require(app.yen.app)
        var config = YEN.SurfaceConfiguration()
        config.command = "/bin/sleep 600"
        let controller = TerminalController(app.yen, withBaseConfig: config)
        Self.retainedControllers.append(controller)

        let first = try #require(controller.surfaceTree.first)
        let second = YEN.SurfaceView(engine, baseConfig: config)
        let third = YEN.SurfaceView(engine, baseConfig: config)
        controller.surfaceTree = try controller.surfaceTree
            .inserting(view: second, at: first, direction: .right)
            .inserting(view: third, at: second, direction: .right)
        controller.focusedSurface = first
        return (controller, [first, second, third])
    }

    /// Suspends, because a nested run loop does not run what the app put on the main queue.
    private static func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<80 where !condition() {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    @Test func focusMovesToAPaneThatStaysWhenTwoPanesCloseTogether() throws {
        let (controller, panes) = try threePanes()

        controller.closeSurface(panes[0], withConfirmation: false)
        #expect(controller.focusedSurface === panes[1])
        controller.closeSurface(panes[1], withConfirmation: false)
        #expect(controller.focusedSurface === panes[2])
    }

    #if DEBUG && YEN_VT_DEBUG
    @Test func developerSplitRejectsCommandPaneBeforeMount() throws {
        let (controller, panes) = try threePanes()
        let before = controller.surfaceTree.map(\.id)
        let anchor = panes[0]
        #expect(!anchor.canHostDeveloperSplit)
        var launches = 0
        let pending = YEN.SurfaceView(physicalFont: Data([1])) { _, _, _, _ in
            launches += 1
            return nil
        }
        defer { pending.cancelDirect() }
        let result = controller.insertSplit(at: anchor, direction: .right) { pending }
        #expect(result == nil)
        #expect(controller.surfaceTree.map(\.id) == before)
        #expect(launches == 0)
    }
    #endif

    @Test func splitRejectsStaleTargetsAndDoesNotRetryFailedCreation() throws {
        let (controller, panes) = try threePanes()
        let anchor = panes[0]
        let stale = panes[2]
        controller.surfaceTree = controller.surfaceTree.removing(try #require(controller.surfaceTree.find(id: stale.id)))
        let before = controller.surfaceTree.map(\.id)
        var attempts = 0
        enum Failure: Error { case refused }
        func refuse() throws -> YEN.SurfaceView {
            attempts += 1
            throw Failure.refused
        }
        let rejected = try controller.insertSplit(at: stale, direction: .right, make: refuse)
        #expect(rejected == nil)
        #expect(attempts == 0)
        do {
            _ = try controller.insertSplit(at: anchor, direction: .right, make: refuse)
            Issue.record("A failed launch must reach the caller")
        } catch Failure.refused {}
        #expect(attempts == 1)
        #expect(controller.surfaceTree.map(\.id) == before)
        #expect(controller.focusedSurface === anchor)
    }

    @Test func splitUndoAndRedoReuseOneViewAndReleaseItAfterExpiration() async throws {
        let controller = try threePanes().controller
        let anchor = try #require(controller.focusedSurface)
        let before = controller.surfaceTree.map(\.id)
        let manager = try #require(controller.undoManager)
        let factory = try #require(controller.yen.paneFactory)
        var launches = 0
        let weakPane = try autoreleasepool {
            let result = controller.insertSplit(at: anchor, direction: .right) {
                launches += 1
                var config = YEN.SurfaceConfiguration()
                config.command = "/bin/sleep 600"
                return factory.make(config)
            }
            let pane = try #require(result)
            #expect(controller.surfaceTree.map(\.id) == [anchor.id, pane.id] + Array(before.dropFirst()))
            return Weak(pane)
        }
        manager.undo()
        #expect(controller.surfaceTree.map(\.id) == before)
        let id = try #require(weakPane.value?.id)
        manager.redo()
        #expect(controller.surfaceTree.contains { $0 === weakPane.value && $0.id == id })
        #expect(launches == 1)
        manager.undo()
        manager.removeAllActions(withTarget: controller)
        await Self.waitUntil { weakPane.value == nil }
        #expect(weakPane.value == nil)
    }

    @Test func aClosedPaneDoesNotStayFocused() async throws {
        let (controller, panes) = try threePanes()
        panes[0].focusDidChange(true)
        try #require(panes[0].focused)

        controller.closeSurface(panes[0], withConfirmation: false)
        await Self.waitUntil { !panes[0].focused }

        #expect(!panes[0].focused)
    }

    @Test func undoBringsThePanesBackWithFocusInTheTree() throws {
        let (controller, panes) = try threePanes()
        controller.closeSurface(panes[0], withConfirmation: false)
        controller.closeSurface(panes[1], withConfirmation: false)

        try #require(controller.undoManager).undo()

        #expect(controller.surfaceTree.map(\.id) == panes.map(\.id))
        let focused = try #require(controller.focusedSurface)
        #expect(controller.surfaceTree.contains(focused))
    }

    @Test func savedStateNamesOnlyPanesThatStay() throws {
        let (controller, panes) = try threePanes()
        controller.closeSurface(panes[0], withConfirmation: false)
        controller.closeSurface(panes[1], withConfirmation: false)

        let state = TerminalRestorableState(from: controller)

        #expect(state.surfaceTree.map(\.id) == [panes[2].id])
        #expect(state.focusedSurface == panes[2].id.uuidString)
    }

    /// AppKit saves each responder on its own flag, and the window's delegate
    /// writes the pane tree, so a tree change has to mark the window itself.
    @Test func aTreeChangeMarksTheWindowForSaving() throws {
        let (controller, _) = try threePanes()
        let window = try #require(controller.window)
        let read = NSSelectorFromString("_hasInvalidRestorableState")
        let write = NSSelectorFromString("_setHasInvalidRestorableState:")
        try #require(window.responds(to: read) && window.responds(to: write))
        typealias Write = @convention(c) (NSObject, Selector, Bool) -> Void
        unsafeBitCast(window.method(for: write), to: Write.self)(window, write, false)
        try #require(window.value(forKey: "_hasInvalidRestorableState") as? Bool == false)

        controller.surfaceTree = controller.surfaceTree.equalized()

        #expect(window.value(forKey: "_hasInvalidRestorableState") as? Bool == true)
    }

    @Test func closedPanesAreReleasedOnceTheyCannotBeUndone() async throws {
        let controller = try threePanes().controller
        let window = try #require(controller.window)
        window.orderFront(nil)
        defer { window.orderOut(nil) }
        try await Task.sleep(for: .milliseconds(500))

        let closed = try closeFirstTwoPanes(of: controller)
        try await Task.sleep(for: .milliseconds(500))
        try #require(controller.undoManager).removeAllActions(withTarget: controller)
        await Self.waitUntil { closed.allSatisfy { $0.value == nil } }

        #expect(closed.map { $0.value == nil } == [true, true])
        #expect(window.firstResponder === controller.surfaceTree.first)
    }

    private func closeFirstTwoPanes(of controller: TerminalController) throws -> [Weak<YEN.SurfaceView>] {
        try autoreleasepool {
            let panes = Array(controller.surfaceTree.prefix(2))
            try #require(panes.count == 2)
            controller.focusedSurface = panes[0]
            for pane in panes { controller.closeSurface(pane, withConfirmation: false) }
            return panes.map { Weak($0) }
        }
    }
}
