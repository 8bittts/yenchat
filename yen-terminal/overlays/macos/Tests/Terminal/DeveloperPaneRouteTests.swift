#if DEBUG
import Testing
@testable import YEN

@MainActor
struct DeveloperPaneRouteTests {
    final class Node {}
    typealias Route = DeveloperPaneRoute<Node, Node, Session>

    @MainActor
    final class Session: DeveloperPaneSession {
        let view = Node()
        var inputs: [String] = []
        var closes = 0
        var onClose: (() -> Void)?
        func inputText(_ text: String) throws {
            guard !text.isEmpty else { throw Failure.rejected }
            inputs.append(text)
        }
        func close() {
            closes += 1
            onClose?()
        }
    }

    enum Failure: Error { case rejected }
    let owner = Node()
    let leaf = Node()
    let sibling = Node()
    let session = Session()

    func live(_ leaf: Node, _ first: Node?, key: Bool = true) -> Route.Context {
        .init(owner: owner, leaf: leaf, child: session.view, focused: self.leaf,
              firstResponder: first, key: key, hasSheet: false)
    }

    @Test func scriptsRequireTheAddressedLeafAndPropagateRejection() throws {
        let route = Route(session, for: leaf)
        let ticket = try route.mount(owner: owner, leaf: leaf)
        #expect(throws: Route.Denied.self) {
            try route.input("wrong", via: ticket, in: live(sibling, sibling))
        }
        let context = live(leaf, sibling, key: false)
        try route.input("accepted", via: ticket, in: context)
        #expect(throws: Failure.rejected) { try route.input("", via: ticket, in: context) }
        #expect(session.inputs == ["accepted"])
    }

    @Test func shortcutsAndFocusCannotBorrowAnEngineResponder() throws {
        let route = Route(session, for: leaf)
        let ticket = try route.mount(owner: owner, leaf: leaf)
        let child = session.view
        var calls = 0
        for context in [live(leaf, sibling), live(leaf, nil), live(leaf, child, key: false),
                        Route.Context(owner: owner, leaf: leaf, child: child, focused: sibling,
                                      firstResponder: child, key: true, hasSheet: false),
                        Route.Context(owner: owner, leaf: leaf, child: child, focused: leaf,
                                      firstResponder: child, key: true, hasSheet: true)] {
            #expect(throws: Route.Denied.self) {
                try route.perform(.shortcut, via: ticket, in: context) { _ in calls += 1 }
            }
            #expect(throws: Route.Denied.self) {
                try route.perform(.focus, via: ticket, in: context) { _ in calls += 1 }
            }
        }
        try route.perform(.focus, via: ticket, in: live(leaf, leaf)) { target in
            #expect(target === child)
            calls += 1
        }
        try route.perform(.shortcut, via: ticket, in: live(leaf, child)) { target in
            #expect(target === child)
            calls += 1
        }
        #expect(calls == 2)
    }

    @Test func undoKeepsSessionAndInvalidatesPendingWork() throws {
        let route = Route(session, for: leaf)
        let old = try route.mount(owner: owner, leaf: leaf)
        let context = live(leaf, session.view)
        try route.input("before", via: old, in: context)
        route.detach(old)
        #expect(throws: Route.Denied.self) { try route.input("gone", via: old, in: context) }
        let current = try route.mount(owner: owner, leaf: leaf)
        route.detach(old)
        #expect(throws: Route.Denied.self) { try route.input("late", via: old, in: context) }
        try route.input("after", via: current, in: context)
        #expect(session.inputs == ["before", "after"])
        #expect(session.closes == 0)
    }

    @Test func transferRejectsTheOldOwnerAndReplacementViews() throws {
        let route = Route(session, for: leaf)
        let old = try route.mount(owner: owner, leaf: leaf)
        #expect(throws: Route.Denied.self) { try route.mount(owner: owner, leaf: sibling) }
        let next = Node()
        let ticket = try route.mount(owner: next, leaf: leaf)
        let stale = live(leaf, session.view)
        #expect(throws: Route.Denied.self) { try route.input("old", via: old, in: stale) }
        #expect(throws: Route.Denied.self) { try route.input("wrong", via: ticket, in: stale) }
        let replacement = Route.Context(owner: next, leaf: leaf, child: sibling, focused: leaf,
                                        firstResponder: sibling, key: true, hasSheet: false)
        #expect(throws: Route.Denied.self) { try route.input("replacement", via: ticket, in: replacement) }
        let moved = Route.Context(owner: next, leaf: leaf, child: session.view, focused: leaf,
                                  firstResponder: session.view, key: true, hasSheet: false)
        try route.input("moved", via: ticket, in: moved)
        #expect(session.inputs == ["moved"])
        #expect(session.closes == 0)
    }

    @Test func finalReleaseAndReentrantCloseAreSafe() throws {
        var route: Route? = Route(session, for: leaf)
        let ticket = try #require(route).mount(owner: owner, leaf: leaf)
        let context = live(leaf, session.view)
        session.onClose = { [weak route] in
            guard let route else { return }
            #expect(throws: Route.Denied.self) { try route.input("late", via: ticket, in: context) }
            route.close()
        }
        route?.close()
        #expect(throws: Route.Denied.self) { try route?.mount(owner: owner, leaf: leaf) }
        route = nil
        #expect(session.closes == 1)
        let other = Session()
        var reversible: Route? = Route(other, for: leaf)
        let pending = try #require(reversible).mount(owner: owner, leaf: leaf)
        reversible?.detach(pending)
        reversible = nil
        #expect(other.closes == 1)
    }
}
#endif
