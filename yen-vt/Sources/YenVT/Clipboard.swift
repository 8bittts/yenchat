// The clipboard side of OSC 52, OSC 1337 and OSC 5522. The library asks
// synchronously and must be answered before the callback returns
// (guide-effects: Clipboard writes and reads), so a provider answers from
// state it already has. The package ships only the denying provider; tests
// inject a fake, and no part of the package touches the system pasteboard.
import Dispatch
import Foundation

public struct ClipboardContent: Sendable, Equatable {
    public let mime: String
    public let data: [UInt8]

    public init(mime: String, data: [UInt8]) {
        self.mime = mime
        self.data = data
    }
}

public protocol PaneClipboard: AnyObject, Sendable {
    /// Whether a write can succeed, now or after the person agrees; DA1 reports
    /// clipboard access unless writes are denied, as the reference does.
    var allowsWrite: Bool { get }
    /// Commit every representation together, or refuse. Called on the
    /// terminal queue: never block.
    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool
    /// The requested representations, or nil to deny.
    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]?
}

enum ClipboardAccess: Sendable { case allow, deny, ask }

public final class DenyingClipboard: PaneClipboard {
    public init() {}
    public var allowsWrite: Bool { false }
    public func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    public func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? { nil }
}

/// A pane's clipboard that answers from a stored per-pane decision, so a
/// callback never waits for the host. `ask` denies the request now and sends
/// it to the host's queue; the host asks the user there and stores the answer
/// with `decide`, which the next request uses. Allowed writes are stored and
/// handed to the host's queue (the main queue in the app) to reach the
/// system pasteboard; the host keeps the readable contents current with
/// `setContents`. `granted` is ignored: the stored decision is the grant.
public final class DecidedClipboard: PaneClipboard, @unchecked Sendable {
    public enum Decision: Sendable, Equatable { case allow, deny, ask }
    public enum Access: Sendable, Equatable { case read, write }

    public struct Request: Sendable, Equatable {
        public let access: Access
        public let location: Int32
        public let mimes: [String]
    }

    private let lock = NSLock()
    // Owned by lock.
    private var readDecision: Decision
    private var writeDecision: Decision
    private var stored: [ClipboardContent] = []
    private let hostQueue: DispatchQueue
    private let onRequest: @Sendable (Request) -> Void
    private let onWrite: @Sendable ([ClipboardContent]) -> Void

    public init(read: Decision = .ask, write: Decision = .ask, hostQueue: DispatchQueue = .main,
                onRequest: @escaping @Sendable (Request) -> Void = { _ in },
                onWrite: @escaping @Sendable ([ClipboardContent]) -> Void = { _ in }) {
        readDecision = read
        writeDecision = write
        self.hostQueue = hostQueue
        self.onRequest = onRequest
        self.onWrite = onWrite
    }

    /// Store the host's answer for later requests of this pane.
    public func decide(_ access: Access, _ decision: Decision) {
        lock.lock()
        defer { lock.unlock() }
        switch access {
        case .read: readDecision = decision
        case .write: writeDecision = decision
        }
    }

    public func setContents(_ contents: [ClipboardContent]) {
        lock.lock()
        stored = contents
        lock.unlock()
    }

    public var contents: [ClipboardContent] {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }

    public var allowsWrite: Bool {
        lock.lock()
        defer { lock.unlock() }
        return writeDecision != .deny
    }

    public func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool {
        lock.lock()
        let decision = writeDecision
        if decision == .allow { stored = contents }
        lock.unlock()
        switch decision {
        case .allow:
            let handler = onWrite
            hostQueue.async { handler(contents) }
            return true
        case .deny:
            return false
        case .ask:
            ask(Request(access: .write, location: location, mimes: contents.map(\.mime)))
            return false
        }
    }

    public func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? {
        lock.lock()
        let decision = readDecision
        let answer = stored
        lock.unlock()
        switch decision {
        case .allow:
            return answer.isEmpty ? nil : answer
        case .deny:
            return nil
        case .ask:
            ask(Request(access: .read, location: location, mimes: mimes))
            return nil
        }
    }

    private func ask(_ request: Request) {
        let handler = onRequest
        hostQueue.async { handler(request) }
    }
}
