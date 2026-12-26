#if DEBUG
import Foundation
import Testing
@testable import YEN

@MainActor
struct DeveloperPaneLifetimeTests {
    @Test func childExitAloneDoesNotFinishThePane() throws {
        let life = DeveloperPaneLifetime()
        #expect(!life.acceptsInput(exited: true))
        #expect(life.requiresConfirmation)
        #expect(life.finish(success: true))
        #expect(!life.requiresConfirmation)
        #expect(!life.acceptsInput(exited: false))
        #expect(life.beginClose())
        #expect(!life.beginClose())
    }

    @Test func cancellationRequiresItsOwnReceipt() {
        let life = DeveloperPaneLifetime()
        #expect(life.beginClose())
        #expect(!life.acceptsInput(exited: false))
        #expect(life.result == nil)
        #expect(!life.beginClose())
        #expect(life.finish(success: false))
        #expect(life.result == false)
        #expect(!life.finish(success: true))
        #expect(life.result == false)
    }

    @Test func aLateObserverCanCompleteSynchronously() {
        let life = DeveloperPaneLifetime()
        #expect(life.acceptsInput(exited: false))
        #expect(life.finish(success: false))
        #expect(life.requiresConfirmation)
        #expect(!life.acceptsInput(exited: false))
        #expect(life.beginClose())
    }

    @Test func quitWaitsForEveryReceiptEvenAfterOwnerRelease() throws {
        let shutdown = DeveloperPaneShutdown()
        let first = UUID(), last = UUID()
        shutdown.track(first)
        shutdown.track(last)
        let leaf = DeveloperPaneRouteTests.Node()
        let owner = DeveloperPaneRouteTests.Node()
        var session: DeveloperPaneRouteTests.Session? = .init()
        let released = { [weak session] in session == nil }
        var route: DeveloperPaneRouteTests.Route? = .init(try #require(session), for: leaf)
        let ticket = try #require(route).mount(owner: owner, leaf: leaf)
        route?.detach(ticket)
        session = nil
        #expect(!released())
        route = nil
        #expect(released())
        var replies: [Bool] = []
        var closes = 0
        shutdown.drain(close: {
            closes += 1
            shutdown.finished(first, success: true)
        }, reply: { replies.append($0) })
        #expect(replies.isEmpty)
        #expect(shutdown.draining)
        shutdown.finished(first, success: true)
        #expect(replies.isEmpty)
        shutdown.finished(last, success: true)
        #expect(replies == [true])
        #expect(closes == 1)
        #expect(!shutdown.pending)
    }

    @Test func rejectedOrExpiredCloseCannotApproveQuit() {
        let shutdown = DeveloperPaneShutdown()
        let one = UUID(), two = UUID()
        shutdown.track(one)
        shutdown.track(two)
        var replies: [Bool] = []
        shutdown.drain(close: {}, reply: { replies.append($0) })
        shutdown.finished(one, success: false)
        shutdown.finished(two, success: true)
        #expect(replies == [false])
        let next = UUID()
        shutdown.track(next)
        shutdown.drain(close: {}, reply: { replies.append($0) })
        shutdown.expire()
        #expect(replies == [false, false])
        #expect(shutdown.pending)
        shutdown.finished(next, success: true)
        #expect(!shutdown.pending)
        #expect(replies.count == 2)
    }

    @Test func switchingPersistenceOnlyBlocksNewDeveloperSessions() {
        let shutdown = DeveloperPaneShutdown()
        let live = DeveloperPaneLifetime()
        #expect(shutdown.allowsLayout(live, persistent: false))
        #expect(shutdown.allowsLayout(live, persistent: true))
        #expect(!shutdown.allowsLayout(nil, persistent: true))
        #expect(shutdown.allowsLayout(nil, persistent: false))
        shutdown.cancelUnstarted()
        #expect(!shutdown.allowsLayout(live, persistent: false))
    }

    @Test(arguments: [false, true])
    func rejectedQuitLeavesOnlyTheClosedWrapperRemovable(timeout: Bool) async {
        let shutdown = DeveloperPaneShutdown()
        let stopped = DeveloperPaneLifetime(), peer = DeveloperPaneLifetime()
        let id = UUID()
        shutdown.track(id)
        shutdown.cancelUnstarted()
        let approved: Bool = await withCheckedContinuation { reply in
            shutdown.drainForTermination(close: {
                #expect(stopped.beginClose())
                #expect(!shutdown.canDiscard(stopped))
            }, reply: { reply.resume(returning: $0) })
            if timeout {
                shutdown.expire()
            } else {
                #expect(stopped.finish(success: false))
                shutdown.finished(id, success: false)
            }
            #expect(!shutdown.canDiscard(stopped))
        }
        #expect(!approved)
        #expect(shutdown.canDiscard(stopped))
        #expect(!shutdown.canDiscard(peer))
        #expect(!shutdown.allowsLayout(stopped, persistent: false))
        #expect(!stopped.acceptsInput(exited: false))
        #expect(!stopped.beginClose())
        #expect(peer.acceptsInput(exited: false))
        #expect(shutdown.pending == timeout)
        if timeout { shutdown.finished(id, success: true) }
        #expect(!shutdown.pending)
    }
}
#endif
