#if DEBUG
import Foundation
@MainActor
final class DeveloperPaneLifetime {
    private(set) var result: Bool?
    private(set) var closing = false

    var requiresConfirmation: Bool { result != true && !closing }

    func acceptsInput(exited: Bool) -> Bool {
        !closing && result == nil && !exited
    }

    func beginClose() -> Bool {
        guard !closing else { return false }
        closing = true
        return true
    }

    func finish(success: Bool) -> Bool {
        guard result == nil else { return false }
        result = success
        return true
    }
}

/// A bridge can still owe a receipt after the last undo reference disappears.
@MainActor
final class DeveloperPaneShutdown {
    private var ids = Set<UUID>()
    var cancelPending: @MainActor () -> Void = {}
    private(set) var acceptingLaunches = true
    private var opening = 0
    private var cancelling = false
    private var replying = false
    private var reply: (@MainActor (Bool) -> Void)?
    private var attempt = UUID()
    private var succeeded = true
    // A failure outside a drain must still veto the next approval once.
    var pending: Bool { opening > 0 || !ids.isEmpty || !succeeded }
    var draining: Bool { reply != nil || cancelling || replying }

    func allowsLayout(_ retained: DeveloperPaneLifetime?, persistent: Bool) -> Bool {
        guard acceptingLaunches, !draining else { return false }
        // Keep Sessions Running applies to creation. An existing local PTY stays local.
        if let retained { return !retained.closing }
        return !persistent
    }

    func canDiscard(_ life: DeveloperPaneLifetime) -> Bool {
        acceptingLaunches && !draining && life.closing
    }

    // The factory can reenter quit before it registers a successful child.
    func launch<T>(_ make: () throws -> T?) rethrows -> T? {
        guard acceptingLaunches, !draining else { return nil }
        opening += 1
        defer {
            opening -= 1
            finishIfReady()
        }
        return try make()
    }

    func cancelUnstarted() {
        guard !cancelling else { return }
        acceptingLaunches = false
        cancelling = true
        cancelPending()
        cancelling = false
        finishIfReady()
    }

    func track(_ id: UUID) { ids.insert(id) }

    func finished(_ id: UUID, success: Bool) {
        guard ids.remove(id) != nil else { return }
        succeeded = succeeded && success
        finishIfReady()
    }

    private func finishIfReady() {
        if !cancelling && opening == 0 && ids.isEmpty { complete(succeeded) }
    }

    func drainForTermination(close: () -> Void, reply: @escaping @MainActor (Bool) -> Void) {
        guard !draining else { DispatchQueue.main.async { reply(false) }; return }
        drain(close: close) { [self] ok in
            // A synchronous last receipt may precede applicationShouldTerminate returning.
            replying = true
            DispatchQueue.main.async { [self] in
                replying = false
                let approved = ok && !pending
                acceptingLaunches = !approved
                reply(approved)
            }
        }
    }

    func drain(close: () -> Void, reply: @escaping @MainActor (Bool) -> Void) {
        guard !draining else { reply(false); return }
        self.reply = reply
        guard opening > 0 || !ids.isEmpty else { complete(succeeded); return }
        attempt = UUID()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, attempt] in
            if self?.attempt == attempt { self?.expire() }
        }
        if !ids.isEmpty { close() }
    }

    func expire() { complete(false) }

    private func complete(_ approved: Bool) {
        guard let callback = reply else { return }
        reply = nil
        succeeded = true
        callback(approved)
    }
}
#endif
