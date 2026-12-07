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
    /// Whether writes are allowed at all; DA1 reports clipboard access only
    /// when they are, as the reference does.
    var allowsWrite: Bool { get }
    /// Commit every representation together, or refuse. Called on the
    /// terminal queue: never block.
    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool
    /// The requested representations, or nil to deny.
    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]?
}

public final class DenyingClipboard: PaneClipboard {
    public init() {}
    public var allowsWrite: Bool { false }
    public func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    public func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? { nil }
}

/// A pane's clipboard that answers from a stored decision.
public final class DecidedClipboard: PaneClipboard, @unchecked Sendable {
    public enum Decision: Sendable, Equatable { case allow, deny, ask }
    public enum Access: Sendable, Equatable { case read, write }

    public struct Request: Sendable, Equatable {
        public let access: Access
        public let location: Int32
        public let mimes: [String]
    }

    public init(read: Decision = .ask, write: Decision = .ask, hostQueue: DispatchQueue = .main,
                onRequest: @escaping @Sendable (Request) -> Void = { _ in },
                onWrite: @escaping @Sendable ([ClipboardContent]) -> Void = { _ in }) {}

    public func decide(_ access: Access, _ decision: Decision) {}
    public func setContents(_ contents: [ClipboardContent]) {}
    public var contents: [ClipboardContent] { [] }
    public var allowsWrite: Bool { false }
    public func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    public func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? { nil }
}
