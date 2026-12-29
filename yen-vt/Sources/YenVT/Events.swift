// What a pane tells its host. Effect callbacks copy borrowed data into these
// values and hand them to the sink queue, which is the main queue in the app,
// so UI work runs on the main actor (guide-effects: The rules for callbacks).
import Dispatch

public struct ProcessExit: Sendable, Equatable {
    /// The exit code when the child exited, or nil when a signal ended it.
    public let code: Int32?
    /// The signal that ended the child, or nil.
    public let signal: Int32?

    init(waitStatus status: Int32) {
        let low = status & 0x7f
        if low == 0 {
            code = (status >> 8) & 0xff
            signal = nil
        } else {
            code = nil
            signal = low
        }
    }
}

public enum PaneEvent: Sendable, Equatable {
    case bell
    case title(String)
    case workingDirectory(String)
    /// The folder that the child starts in. It comes before every report of the child.
    case startFolder(String)
    case notification(title: String, body: String)
    case progress(state: Int32, percent: Int32)
    case semanticPrompt(kind: Int32, exitCode: Int32?)
    case reset
    /// In cells; 0 keeps that side.
    case resizeWindowRequest(columns: UInt16, rows: UInt16)
    case unknownSequence(tag: Int32, bytes: [UInt8], truncated: Bool)
    case renderHold(Bool)
    case renderHoldTimedOut
    case clipboardWritten(location: Int32, mimes: [String])
    case clipboardRead(location: Int32, mimes: [String])
    case selectionChanged
    /// Rows of the screen and its history.
    case scrollbar(total: UInt64, offset: UInt64, visible: UInt64)
    /// The W3C cursor name the program selected with OSC 22.
    case pointerShape(String)
    /// A color a program set, or the default after it dropped its own.
    case colorChanged(HostColorRole, RGBColor)
    /// The host must answer it.
    case clipboard(ClipboardRequest)
    /// The program asks for the title, and only the host knows which one it shows.
    case titleReport
    case childExited(ProcessExit)
    case outputEnded
    /// A fault that does not stop the pane.
    case failed(String)
}

/// Delivers events in order on one queue. The app passes `.main`; a test
/// passes its own serial queue, because the test runner does not run the main
/// queue.
public final class EventSink: @unchecked Sendable {
    private let queue: DispatchQueue
    private let handler: @Sendable (PaneEvent) -> Void
    private let processOnly: Bool

    public convenience init(queue: DispatchQueue = .main, handler: @escaping @Sendable (PaneEvent) -> Void) {
        self.init(queue: queue, processOnly: false, handler: handler)
    }

    init(queue: DispatchQueue, processOnly: Bool, handler: @escaping @Sendable (PaneEvent) -> Void) {
        self.queue = queue
        self.processOnly = processOnly
        self.handler = handler
    }

    func send(_ event: PaneEvent) {
        if processOnly {
            switch event {
            case .childExited, .outputEnded: break
            default: return
            }
        }
        let handler = handler
        queue.async { handler(event) }
    }

    /// Wait until every event sent so far has been handled.
    public func drain() {
        queue.sync {}
    }
}
