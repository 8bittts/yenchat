// The clipboard side of OSC 52, OSC 1337 and OSC 5522. The library asks
// synchronously and must be answered before the callback returns
// (guide-effects: Clipboard writes and reads). A provider answers from state it
// already has. A pane without one sends each request to its host, which can ask
// the person. No part of the package touches the system pasteboard.
import Foundation
import Synchronization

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
    /// The names of every type on the clipboard, for a program that asks for the list.
    func types(location: Int32) -> [String]
}

extension PaneClipboard {
    public func types(location: Int32) -> [String] { [] }
}

typealias ClipboardAccess = ConfigurationValues.ClipboardAccess

public final class DenyingClipboard: PaneClipboard {
    public init() {}
    public var allowsWrite: Bool { false }
    public func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    public func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? { nil }
}

/// A program's request that waits for the host. The library wants its answer before the callback returns,
/// so the pane refuses there, keeps the refusal instead of sending it, and answers the program later.
public struct ClipboardRequest: Sendable, Equatable {
    enum Access: Sendable, Equatable { case read(mimes: [String], list: Bool), write([ClipboardContent]) }
    enum Status: String { case refused = "EPERM", unsupported = "ENOSYS", failed = "EIO", done = "DONE" }

    let access: Access
    /// A `GhosttyClipboardLocation`.
    let location: Int32
    let refusal: [UInt8]
    /// The person already agreed: a remembered answer, or the password of a paste event.
    var granted = false
    /// What a remembered answer belongs to.
    var password: [UInt8]?

    var kind: ClipboardPasswords.Kind {
        if case .read = access { .read } else { .write }
    }

    /// Every name of the one text representation (src/terminal/clipboard.zig isTextMime).
    static let textTypes: Set = ["text/plain", "text/plain;charset=utf-8", "UTF8_STRING", "TEXT", "STRING"]

    /// OSC 5522 reports how a request ended. OSC 52 cannot.
    var reportsStatus: Bool { refusal.starts(with: "\u{1B}]5522;".utf8) }

    func reply(_ status: Status) -> [UInt8] {
        guard reportsStatus else { return [] }
        return Array(String(decoding: refusal, as: UTF8.self)
            .replacing("status=EPERM", with: "status=\(status.rawValue)").utf8)
    }

    /// `contents` name their text "text/plain", but the program gets each type under the name it asked for.
    /// The library's own encoding: another terminal reads the same request and answers it at once.
    func reply(serving contents: [ClipboardContent], available: [String]) throws -> [UInt8] {
        guard case .read(let mimes, let list) = access else { return [] }
        let end = refusal.last == 7 ? "\u{7}" : "\u{1B}\\"
        let head = String(decoding: refusal.dropLast(end.utf8.count), as: UTF8.self).replacing(":status=EPERM", with: "")
        let types = Data(((list ? ["."] : []) + mimes).joined(separator: " ").utf8).base64EncodedString()
        let served = mimes.compactMap { mime in
            contents.first { $0.mime == mime || Self.textTypes.isSuperset(of: [$0.mime, mime]) }
                .map { ClipboardContent(mime: mime, data: $0.data) }
        }
        let core = try TerminalCore(geometry: Geometry(cols: 1, rows: 1, cellWidth: 1, cellHeight: 1),
                                    scrollback: .reference, label: "clipboard")
        let bytes = Mutex<[UInt8]>([])
        let effects = EffectContext(sink: EventSink { _ in }, writePTY: { sent in bytes.withLock { $0 += sent } },
                                    clipboard: ServedClipboard(contents: served, available: available),
                                    identity: .yen(version: ""), colorScheme: .dark, geometry: core.geometry, enquiry: "")
        try core.perform { t in
            try installEffects(t, context: effects, switches: EffectSwitches())
            core.own(callbackContext: effects)
        }
        core.write(Array((head + (reportsStatus ? ";" + types : "?") + end).utf8))
        return bytes.withLock { $0 }
    }
}

private final class ServedClipboard: PaneClipboard {
    let contents: [ClipboardContent], available: [String]
    let allowsWrite = false

    init(contents: [ClipboardContent], available: [String]) {
        self.contents = contents
        self.available = available
    }

    func write(location: Int32, contents: [ClipboardContent], granted: Bool) -> Bool { false }
    func read(location: Int32, mimes: [String], granted: Bool) -> [ClipboardContent]? { contents }
    func types(location: Int32) -> [String] { available }
}
