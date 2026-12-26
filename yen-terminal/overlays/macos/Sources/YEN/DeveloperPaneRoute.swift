#if DEBUG
@MainActor
protocol DeveloperPaneSession: AnyObject {
    associatedtype Child: AnyObject
    var view: Child { get }
    func inputText(_ text: String) throws
    func close()
}

@MainActor
final class DeveloperPaneRoute<Owner: AnyObject, Leaf: AnyObject, Session: DeveloperPaneSession> {
    final class Ticket {
        fileprivate weak var owner: Owner?
        fileprivate weak var leaf: Leaf?

        fileprivate init(_ owner: Owner, _ leaf: Leaf) {
            self.owner = owner
            self.leaf = leaf
        }
    }

    struct Context {
        let owner: Owner
        let leaf: Leaf
        let child: Session.Child
        let focused: Leaf?
        let firstResponder: AnyObject?
        let key: Bool
        let hasSheet: Bool
    }

    enum Action { case focus, shortcut }
    enum Denied: Error { case unavailable, inactive }

    private weak var original: Leaf?
    private var session: Session?
    private var current: Ticket?

    init(_ session: Session, for leaf: Leaf) {
        self.session = session
        original = leaf
    }

    isolated deinit { session?.close() }

    func mount(owner: Owner, leaf: Leaf) throws -> Ticket {
        guard original === leaf, session != nil else { throw Denied.unavailable }
        let ticket = Ticket(owner, leaf)
        current = ticket
        return ticket
    }

    func detach(_ ticket: Ticket) {
        if current === ticket { current = nil }
    }

    func close() {
        let closing = session
        session = nil
        current = nil
        closing?.close()
    }

    private func resolve(_ ticket: Ticket, _ context: Context) throws -> Session {
        guard let session, current === ticket, ticket.leaf === context.leaf,
              ticket.owner === context.owner,
              session.view === context.child else { throw Denied.unavailable }
        return session
    }

    func input(_ text: String, via ticket: Ticket, in context: Context) throws {
        try resolve(ticket, context).inputText(text)
    }

    // makeFirstResponder can reenter the controller or leave the window itself as responder.
    func transfer(via ticket: Ticket, window: AnyObject, previous: Leaf?, context: () throws -> Context,
                  make: (Session.Child) -> Bool, select: () -> Void, restore: (Leaf?) -> Void) throws {
        let before = try context()
        _ = try resolve(ticket, before)
        guard before.key, !before.hasSheet, before.firstResponder === before.leaf,
              before.focused === previous || before.focused === before.leaf else { throw Denied.inactive }
        let accepted = make(before.child)
        let after = try context()
        _ = try resolve(ticket, after)
        guard after.key, !after.hasSheet, after.focused === previous || after.focused === after.leaf else {
            throw Denied.inactive
        }
        guard accepted, after.firstResponder === after.child else {
            if after.firstResponder === after.leaf || after.firstResponder === after.child ||
                after.firstResponder === window || after.firstResponder == nil {
                restore(previous)
            }
            throw Denied.inactive
        }
        select()
    }

    func perform(_ action: Action, via ticket: Ticket, in context: Context,
                 _ body: (Session.Child) throws -> Void) throws {
        _ = try resolve(ticket, context)
        let child = context.child
        guard context.key, !context.hasSheet, context.focused === context.leaf,
              context.firstResponder === child ||
              (action == .focus && context.firstResponder === context.leaf) else {
            throw Denied.inactive
        }
        try body(child)
    }
}
#endif

#if DEBUG && YEN_VT_DEBUG
import AppKit
import YenVTDebug

extension DeveloperPaneRoute where Owner == TerminalController, Leaf == YEN.SurfaceView,
                                   Session.Child == NSView {
    private func mounted(_ leaf: Leaf) throws -> Context {
        guard let child = session?.view else { throw Denied.unavailable }
        guard let owner = BaseTerminalController.controller(owning: leaf) as? TerminalController,
              let window = leaf.window, window.windowController === owner, owner.window === window,
              owner.surfaceTree.contains(leaf), leaf.surfaceModel == nil,
              PaneSessionState.of(paneID: leaf.id) == .local,
              child.window === window, child.superview === leaf else { throw Denied.unavailable }
        return Context(owner: owner, leaf: leaf, child: child, focused: owner.focusedSurface,
                       firstResponder: window.firstResponder,
                       key: window.isKeyWindow && window.isVisible && !child.isHiddenOrHasHiddenAncestor,
                       hasSheet: window.attachedSheet != nil)
    }

    func input(_ text: String, via ticket: Ticket, addressedTo leaf: Leaf) throws {
        try input(text, via: ticket, in: mounted(leaf))
    }

    func releaseCommand(_ event: NSEvent, via ticket: Ticket, addressedTo leaf: Leaf) throws -> Bool {
        let context = try mounted(leaf)
        _ = try resolve(ticket, context)
        guard event.type == .keyUp,
              event.window === context.child.window,
              let keys = context.child as? YENVTManagedKeys, keys.ownsCommandKey(event.keyCode) else { return false }
        guard context.key, !context.hasSheet else {
            keys.forgetKey(event.keyCode)
            return false
        }
        context.child.keyUp(with: event)
        return true
    }

    func shortcut(via ticket: Ticket, addressedTo leaf: Leaf,
                  _ body: (NSView) throws -> Void) throws {
        try perform(.shortcut, via: ticket, in: mounted(leaf), body)
    }

    func focus(via ticket: Ticket, addressedTo leaf: Leaf, previous: Leaf?) throws {
        guard let window = leaf.window, let owner = window.windowController as? TerminalController else {
            throw Denied.unavailable
        }
        try transfer(via: ticket, window: window, previous: previous, context: {
            guard leaf.window === window else { throw Denied.unavailable }
            return try mounted(leaf)
        }, make: { window.makeFirstResponder($0) }, select: {
            owner.focusedSurfaceDidChange(to: leaf)
        }, restore: { previous in
            guard let previous, previous !== leaf, owner.surfaceTree.contains(previous),
                  previous.window === window, !previous.isHiddenOrHasHiddenAncestor else {
                if owner.focusedSurface === leaf { owner.focusedSurfaceDidChange(to: nil) }
                window.makeFirstResponder(nil)
                return
            }
            if owner.focusedSurface !== previous { owner.focusedSurfaceDidChange(to: previous) }
            window.makeFirstResponder(previous)
        })
    }
}
#endif
