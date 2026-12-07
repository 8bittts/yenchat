// The clipboard side of OSC 52, OSC 1337 and OSC 5522. The library asks
// synchronously and must be answered before the callback returns
// (guide-effects: Clipboard writes and reads), so a provider answers from
// state it already has. The package ships only the denying provider; tests
// inject a fake, and no part of the package touches the system pasteboard.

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
